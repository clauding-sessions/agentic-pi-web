// Uploads into a folder of the explorer, files or whole folders. Each file's
// path is relative to that folder (`name` or `folder/sub/name`). Folders on
// the way are created one segment at a time and never followed through a
// link, so a link inside the project cannot send a write outside it.
// `fs` as an object: tests replace `renameSync` and `promises.writeFile` to fail on purpose.
import fs, { lstatSync, mkdirSync, type Stats } from "node:fs";
import { chmod, lstat, mkdtemp, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { FileError, errnoCode } from "./errors.ts";

export const UPLOAD_CONFLICT_STRATEGIES = ["error", "overwrite", "skip"] as const;
export type UploadConflictStrategy = (typeof UPLOAD_CONFLICT_STRATEGIES)[number];

/** `.git` as a case-insensitive disk (macOS) sees it: `.GIT` and `.git.` are the same folder there. */
export function isGitName(name: string): boolean {
  return name.replace(/[. ]+$/, "").toLowerCase() === ".git";
}

function invalidNameError(name: string): string | null {
  if (!name || name === "." || name === ".." || name.includes("\0")) return `Invalid file name: ${name || "(empty)"}`;
  return null;
}

/** A single entry name: no path, no `.`/`..`, no NUL. */
export function validateEntryName(name: string): string | null {
  const invalid = invalidNameError(name);
  if (invalid) return invalid;
  if (name.includes("/") || basename(name) !== name) return `File names must not contain a path: ${name}`;
  return null;
}

/**
 * Checks each path inside the upload folder: relative, `/`-separated, no
 * empty, `.` or `..` segment, no `.git`. A path that is also another one's
 * folder is refused, since one of the two could never be written.
 */
export function validateUploadPaths(paths: readonly string[]): string | null {
  if (paths.length === 0) return "No files selected";
  const seen = new Set<string>();
  const folders = new Set<string>();
  for (const uploadPath of paths) {
    if (uploadPath.startsWith("/")) return `Upload paths must be relative: ${uploadPath}`;
    const segments = uploadPath.split("/");
    for (const segment of segments) {
      const invalid = invalidNameError(segment);
      if (invalid) return `${invalid} in ${uploadPath || "(empty)"}`;
      if (isGitName(segment)) return `Cannot upload into .git: ${uploadPath}`;
    }
    if (seen.has(uploadPath)) return `Duplicate file name in upload: ${uploadPath}`;
    seen.add(uploadPath);
    for (let index = 1; index < segments.length; index += 1) folders.add(segments.slice(0, index).join("/"));
  }
  for (const uploadPath of paths) {
    if (folders.has(uploadPath)) return `${uploadPath} is both a file and a folder in the upload`;
  }
  return null;
}

function lstatOrNull(target: string): Stats | null {
  try {
    return lstatSync(target);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return null;
    throw error;
  }
}

/** The destination of an upload path, or null when a folder on the way is missing or no real folder. */
function existingDestination(directory: string, uploadPath: string): string | null {
  const segments = uploadPath.split("/");
  let current = directory;
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    const stat = lstatOrNull(current);
    if (!stat || !stat.isDirectory()) return null;
  }
  return join(current, segments[segments.length - 1] ?? "");
}

export interface UploadTargetInspection {
  conflicts: string[];
  nonReplaceable: string[];
}

/** Which upload paths exist already, and which of those are no regular file (a folder, a link). */
export function inspectUploadTargets(directory: string, uploadPaths: readonly string[]): UploadTargetInspection {
  const conflicts: string[] = [];
  const nonReplaceable: string[] = [];
  for (const uploadPath of uploadPaths) {
    const destination = existingDestination(directory, uploadPath);
    const stat = destination ? lstatOrNull(destination) : null;
    if (!stat) continue;
    conflicts.push(uploadPath);
    if (!stat.isFile()) nonReplaceable.push(uploadPath);
  }
  return { conflicts, nonReplaceable };
}

/**
 * Creates the folders of one upload path and returns the file's destination.
 * Synchronous, so nothing runs between a segment's check and the next one.
 */
export function prepareUploadDestination(directory: string, uploadPath: string): string {
  const segments = uploadPath.split("/");
  let current = directory;
  for (let index = 0; index < segments.length - 1; index += 1) {
    current = join(current, segments[index] ?? "");
    let stat = lstatOrNull(current);
    if (!stat) {
      try {
        mkdirSync(current);
      } catch (error) {
        if (errnoCode(error) !== "EEXIST") throw error;
      }
      stat = lstatSync(current);
    }
    if (!stat.isDirectory()) throw new FileError(409, `${segments.slice(0, index + 1).join("/")} is not a folder`);
  }
  return join(current, segments[segments.length - 1] ?? "");
}

/** Writes a new file; `wx` refuses whatever appeared there since the check, a link included. */
export async function writeNewUploadFile(destination: string, bytes: Uint8Array): Promise<void> {
  await fs.promises.writeFile(destination, bytes, { flag: "wx", mode: 0o666 });
}

/** Replaces a regular file; the old one stays whole until its complete replacement is renamed over it. */
export async function replaceUploadFile(destination: string, bytes: Uint8Array): Promise<void> {
  const stat = await lstat(destination);
  if (!stat.isFile()) throw new FileError(409, "Cannot replace a folder or link");
  // A private folder beside the destination keeps the rename on one filesystem.
  const staging = await mkdtemp(join(dirname(destination), ".p2w-upload-"));
  const stagingFile = join(staging, "upload");
  try {
    await fs.promises.writeFile(stagingFile, bytes, { flag: "wx", mode: stat.mode & 0o777 });
    await chmod(stagingFile, stat.mode & 0o777);
    // Check and rename with nothing awaited between them.
    if (!lstatSync(destination).isFile()) throw new FileError(409, "Cannot replace a folder or link");
    fs.renameSync(stagingFile, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
