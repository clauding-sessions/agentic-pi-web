// Files through /api/files: the viewer's reads and live watch, and the
// explorer's new folder, move and delete. A path goes into the URL encoded per
// segment (lib/files/file-paths.ts); `sessionId` lets a session read the files it
// was granted outside the allowed folders.
import { encodeFilePathForApi } from "../files/file-paths";
import type { UploadError, UploadItem } from "../files/file-upload";
import { pageId } from "../debug/page-debug";
import { ensureOk, jsonRequest, readOkJson } from "./http";

export type FileApiType = "read" | "download" | "meta" | "preview" | "watch";

/** The URL of a file for a read, a download, a preview or a watch; also what a link or an image shows. */
export function fileUrl(filePath: string, type: FileApiType, sessionId?: string | null, params: Record<string, string | number | undefined> = {}): string {
  const search = new URLSearchParams({ type });
  if (sessionId) search.set("sessionId", sessionId);
  // A watch is a stream: the page that holds it, for the Debug panel's connected pages.
  if (type === "watch") search.set("holder", pageId());
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  return `/api/files/${encodeFilePathForApi(filePath)}?${search.toString()}`;
}

/** A file's size and change time; a refusal comes as `error` in the same answer. */
export interface FileMeta {
  size?: number;
  mtime?: string;
  error?: string;
}

export async function readFileMeta(filePath: string, sessionId?: string | null): Promise<FileMeta> {
  return (await fetch(fileUrl(filePath, "meta", sessionId))).json() as Promise<FileMeta>;
}

/** A chunk of a text file from `offset`; `nextOffset` says where the next one starts. */
export interface FileText {
  content: string;
  language: string;
  size: number;
  nextOffset: number;
  truncated: boolean;
  // A NUL in the first bytes (lib/text-preview.ts): no text view, only the download.
  binary?: boolean;
  mtime?: string;
  error?: string;
}

export async function readFileText(filePath: string, sessionId?: string | null, offset = 0): Promise<FileText> {
  return (await fetch(fileUrl(filePath, "read", sessionId, { offset: offset || undefined }))).json() as Promise<FileText>;
}

/** The whole file as text (the download), for a preview that needs all of it. */
export async function downloadFileText(filePath: string, sessionId: string | null | undefined, signal: AbortSignal): Promise<string> {
  const response = await fetch(fileUrl(filePath, "download", sessionId), { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

/** The file's change events (`connected`, `change`). */
export function watchFile(filePath: string, sessionId?: string | null): EventSource {
  return new EventSource(fileUrl(filePath, "watch", sessionId));
}

/** One entry of a folder listing. */
export interface DirectoryEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
  /** Where a directory link leads when that is outside the browsable roots. */
  outsideLinkTarget?: string;
  /** That target contains the project or the home folder. */
  outsideLinkEncloses?: boolean;
  /** Why the entry is normally left out; only listings with `hidden` report it. */
  hidden?: string;
}

/** A folder's entries; `hidden` lists the ones normally left out as well. */
export async function listDirectory(dirPath: string, hidden = false): Promise<DirectoryEntry[]> {
  const response = await fetch(`/api/files/${encodeFilePathForApi(dirPath)}?type=list${hidden ? "&hidden=1" : ""}`);
  return (await readOkJson<{ entries?: DirectoryEntry[] }>(response, "Failed to load files")).entries ?? [];
}

/**
 * Lets the explorer open a link that leads outside the allowed folders. Sends
 * the target the operator was shown, so a link pointed elsewhere since the
 * listing is refused instead of granting a directory nobody looked at.
 */
export async function allowOutsideLink(linkPath: string, target: string): Promise<void> {
  const response = await fetch(`/api/files/${encodeFilePathForApi(linkPath)}?type=allow-link`, jsonRequest("POST", { target }));
  await ensureOk(response, "Failed to allow the linked folder");
}

/** The explorer's `mkdir`, `move` and `delete`. */
async function manage(target: string, type: "mkdir" | "move" | "delete", body: object): Promise<{ path?: string }> {
  const res = await fetch(`/api/files/${encodeFilePathForApi(target)}?type=${type}`, jsonRequest("POST", body));
  const data = await res.json().catch(() => ({})) as { path?: string; error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (HTTP ${res.status})`);
  return data;
}

/** @returns The new folder's path */
export async function createFolder(parent: string, name: string): Promise<string> {
  return (await manage(parent, "mkdir", { name })).path ?? "";
}

/** Moves `source` into `destination` as `name`; returns where it landed. */
export async function moveFileEntry(source: string, destination: string, name: string): Promise<string> {
  return (await manage(source, "move", { destination, name })).path ?? "";
}

export async function deleteFileEntry(source: string): Promise<void> {
  await manage(source, "delete", {});
}

/** Browser side of `POST /api/files/[...path]?type=upload`; mirrors `lib/files/file-upload.ts`. */
export type UploadConflictStrategy = "error" | "overwrite" | "skip";

export interface UploadResponse {
  uploaded?: string[];
  skipped?: string[];
  errors?: UploadError[];
  conflicts?: string[];
  nonReplaceable?: string[];
  error?: string;
}

/**
 * Uploads files into one directory through the file API.
 * @param targetDirectory The directory the files are written to
 * @param items The files, each at its path inside that directory
 * @param strategy What the server does with a path that already exists
 * @param onProgress Upload progress in percent, when the browser reports it
 * @returns The HTTP status and the parsed response body
 */
export function uploadFiles(
  targetDirectory: string,
  items: readonly UploadItem[],
  strategy: UploadConflictStrategy,
  onProgress?: (progress: number) => void,
): Promise<{ status: number; data: UploadResponse }> {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    for (const item of items) formData.append("files", item.file, item.file.name);
    for (const item of items) formData.append("paths", item.path);

    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `/api/files/${encodeFilePathForApi(targetDirectory)}?type=upload&conflict=${strategy}`,
    );
    xhr.upload.onprogress = (event) => {
      if (onProgress && event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onerror = () => reject(new Error("Network error while uploading files"));
    xhr.onabort = () => reject(new Error("Upload cancelled"));
    xhr.onload = () => {
      let data: UploadResponse = {};
      try {
        data = JSON.parse(xhr.responseText) as UploadResponse;
      } catch {
        if (xhr.responseText) data.error = xhr.responseText;
      }
      resolve({ status: xhr.status, data });
    };
    xhr.send(formData);
  });
}

/** Which of `paths` already exist in `directory`, asked before an upload. */
export async function checkUpload(directory: string, paths: string[]): Promise<UploadResponse> {
  const response = await fetch(`/api/files/${encodeFilePathForApi(directory)}?type=upload-check`, jsonRequest("POST", { paths }));
  return readOkJson<UploadResponse>(response, "Upload check failed");
}
