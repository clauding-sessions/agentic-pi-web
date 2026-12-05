// Files through /api/files: the viewer's reads and live watch, and the
// explorer's new folder, move and delete. A path goes into the URL encoded per
// segment (lib/file-paths.ts); `sessionId` lets a session read the files it
// was granted outside the allowed folders.
import { encodeFilePathForApi } from "../file-paths";
import { pageId } from "../page-debug";
import { jsonRequest } from "./http";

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
