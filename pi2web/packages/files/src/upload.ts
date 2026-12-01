// Uploads into a folder of the tree: each file at its path inside the folder
// (`name`, or `folder/sub/name` for an uploaded folder). Folders on the way
// are created one segment at a time and a link there is refused, never
// followed, so an upload cannot write outside the folder it was aimed at.
import { lstatSync, mkdirSync } from "node:fs";
import { chmod, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const UPLOAD_CONFLICT_STRATEGIES = ["error", "overwrite", "skip"] as const;
export type UploadConflictStrategy = (typeof UPLOAD_CONFLICT_STRATEGIES)[number];

/** One upload's files together; a single file may use all of it. */
export const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
/** Most files in one upload (a folder). */
export const MAX_UPLOAD_FILES = 10_000;
const MAX_UPLOAD_PATH_LENGTH = 4096;

/**
 * `.git` is never listed, so nothing the explorer shows is it or inside it.
 * Compared as a case-insensitive disk (macOS) would: `.GIT` is the same folder there.
 */
export function isGitName(name: string): boolean {
  return name.replace(/[. ]+$/, "").toLowerCase() === ".git";
}

/** A single entry name: not empty, `.`, `..`, no slash or NUL. Null when valid. */
export function invalidNameError(name: string): string | null {
  if (!name || name === "." || name === ".." || name.includes("\0") || name.includes("/") || basename(name) !== name) {
    return "Invalid file name";
  }
  if (Buffer.byteLength(name) > 255) return "File name too long";
  return null;
}

/**
 * Each path relative, `/`-separated, without empty, `.`, `..` or `.git`
 * segments, no duplicates, and none that is also another's folder (one of the
 * two could never be written). Null when valid.
 */
export function validateUploadPaths(paths: readonly string[]): string | null {
  if (paths.length === 0) return "No files selected";
  if (paths.length > MAX_UPLOAD_FILES) return "Too many files in one upload";
  const seen = new Set<string>();
  const folders = new Set<string>();
  for (const uploadPath of paths) {
    if (uploadPath.length > MAX_UPLOAD_PATH_LENGTH || uploadPath.startsWith("/") || uploadPath.includes("\\")) {
      return `Invalid upload path: ${uploadPath.slice(0, 200)}`;
    }
    const segments = uploadPath.split("/");
    for (const segment of segments) {
      if (invalidNameError(segment)) return `Invalid file name in ${uploadPath.slice(0, 200) || "(empty)"}`;
      if (isGitName(segment)) return `Cannot upload into .git: ${uploadPath}`;
    }
    if (seen.has(uploadPath)) return `Duplicate file in upload: ${uploadPath}`;
    seen.add(uploadPath);
    for (let index = 1; index < segments.length; index += 1) folders.add(segments.slice(0, index).join("/"));
  }
  for (const uploadPath of paths) {
    if (folders.has(uploadPath)) return `${uploadPath} is both a file and a folder in the upload`;
  }
  return null;
}

function lstatOrNull(target: string) {
  try {
    return lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The destination when every folder on the way is a real folder; null when one is missing or is not. */
function existingDestination(directory: string, uploadPath: string): string | null {
  const segments = uploadPath.split("/");
  let current = directory;
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    const info = lstatOrNull(current);
    if (!info || !info.isDirectory()) return null;
  }
  return join(current, segments[segments.length - 1] ?? "");
}

export interface UploadTargetInspection {
  conflicts: string[];
  /** Conflicts that are folders or links, which an upload never replaces. */
  nonReplaceable: string[];
}

export function inspectUploadTargets(directory: string, uploadPaths: readonly string[]): UploadTargetInspection {
  const conflicts: string[] = [];
  const nonReplaceable: string[] = [];
  for (const uploadPath of uploadPaths) {
    const destination = existingDestination(directory, uploadPath);
    const info = destination ? lstatOrNull(destination) : null;
    if (!info) continue;
    conflicts.push(uploadPath);
    if (!info.isFile()) nonReplaceable.push(uploadPath);
  }
  return { conflicts, nonReplaceable };
}

export class UploadPathError extends Error {}

/**
 * Creates the folders of one file's path, one segment at a time, and returns
 * the file's destination. Synchronous, so nothing runs between a segment's
 * check and the next one. A segment that is a file or a link is refused.
 */
export function prepareUploadDestination(directory: string, uploadPath: string): string {
  const segments = uploadPath.split("/");
  let current = directory;
  for (let index = 0; index < segments.length - 1; index += 1) {
    current = join(current, segments[index] ?? "");
    let info = lstatOrNull(current);
    if (!info) {
      try {
        mkdirSync(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      info = lstatSync(current);
    }
    if (!info.isDirectory()) throw new UploadPathError(`${segments.slice(0, index + 1).join("/")} is not a folder`);
  }
  return join(current, segments[segments.length - 1] ?? "");
}

/** Writes a new file; `wx` refuses whatever appeared there since the check, a link included. */
export async function writeNewFile(destination: string, bytes: Uint8Array): Promise<void> {
  await writeFile(destination, bytes, { flag: "wx" });
}

/** Replaces a regular file; the old one stays intact until its complete replacement is renamed over it. */
export async function replaceFile(destination: string, bytes: Uint8Array): Promise<void> {
  const info = await lstat(destination);
  if (!info.isFile()) throw new UploadPathError("Cannot replace a folder or link");
  // A private folder beside the destination keeps the rename on one disk.
  const staging = await mkdtemp(join(dirname(destination), ".pi2web-upload-"));
  const stagingFile = join(staging, "upload");
  try {
    await writeFile(stagingFile, bytes, { flag: "wx", mode: info.mode & 0o777 });
    await chmod(stagingFile, info.mode & 0o777);
    // The destination may have changed since: check and rename with nothing awaited between.
    const current = lstatSync(destination);
    if (!current.isFile()) throw new UploadPathError("Cannot replace a folder or link");
    renameSync(stagingFile, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
