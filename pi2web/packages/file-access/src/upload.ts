// Uploads into a folder: the explorer's Upload (files or a whole folder) and
// files dropped onto the chat. Each file goes with its path inside the target
// folder; its folders are created one segment at a time, and a segment that is
// a file or a link is refused, so a link in the project never sends a write
// outside the allowed folders.
import { lstatSync, mkdirSync, renameSync } from "node:fs";
import { chmod, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const UPLOAD_CONFLICT_STRATEGIES = ["error", "overwrite", "skip"] as const;
export type UploadConflictStrategy = (typeof UPLOAD_CONFLICT_STRATEGIES)[number];

/** One upload's files together; a single file may use all of it. */
export const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
/** Most files in one upload (a dropped folder). */
export const MAX_UPLOAD_FILES = 10_000;

/**
 * `.git` is never listed, so nothing the explorer shows is it or inside it.
 * Compared as a case-insensitive disk would: `.GIT` and `.git.` too.
 */
export function isGitName(name: string): boolean {
  return name.replace(/[. ]+$/, "").toLowerCase() === ".git";
}

function invalidName(name: string): string | null {
  if (!name || name === "." || name === ".." || name.includes("\0")) return `Invalid file name: ${name || "(empty)"}`;
  if (name.includes("/") || name.includes("\\") || basename(name) !== name) return `Invalid file name: ${name}`;
  return null;
}

/** A single entry name (a new folder, a rename): null when fine, else why not. */
export function entryNameError(name: string): string | null {
  return invalidName(name) ?? (isGitName(name) ? `Cannot use the name ${name}` : null);
}

/**
 * Each path relative to the upload folder: `/`-separated, no empty, `.` or
 * `..` segment, no `.git`, no duplicates, and none that is also another's folder.
 */
export function validateUploadPaths(paths: readonly string[]): string | null {
  if (paths.length === 0) return "No files selected";
  const seen = new Set<string>();
  const folders = new Set<string>();
  for (const uploadPath of paths) {
    if (uploadPath.startsWith("/") || uploadPath.includes("\\")) return `Upload paths must be relative: ${uploadPath}`;
    const segments = uploadPath.split("/");
    for (const segment of segments) {
      const invalid = invalidName(segment);
      if (invalid) return `${invalid} in ${uploadPath || "(empty)"}`;
      if (isGitName(segment)) return `Cannot upload into .git: ${uploadPath}`;
    }
    if (seen.has(uploadPath)) return `Duplicate file name in upload: ${uploadPath}`;
    seen.add(uploadPath);
    for (let i = 1; i < segments.length; i++) folders.add(segments.slice(0, i).join("/"));
  }
  const both = paths.find((p) => folders.has(p));
  return both === undefined ? null : `${both} is both a file and a folder in the upload`;
}

function lstatOrNull(target: string) {
  try {
    return lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The destination, or null when a folder on the way is missing or not a real folder. */
function existingDestination(directory: string, uploadPath: string): string | null {
  const segments = uploadPath.split("/");
  let current = directory;
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment);
    const s = lstatOrNull(current);
    if (!s || !s.isDirectory() || s.isSymbolicLink()) return null;
  }
  return join(current, segments.at(-1) ?? "");
}

/** Which paths exist already, and which of those cannot be replaced (a folder or a link). */
export function inspectUploadTargets(directory: string, uploadPaths: readonly string[]): { conflicts: string[]; nonReplaceable: string[] } {
  const conflicts: string[] = [];
  const nonReplaceable: string[] = [];
  for (const uploadPath of uploadPaths) {
    const destination = existingDestination(directory, uploadPath);
    const s = destination ? lstatOrNull(destination) : null;
    if (!s) continue;
    conflicts.push(uploadPath);
    if (!s.isFile() || s.isSymbolicLink()) nonReplaceable.push(uploadPath);
  }
  return { conflicts, nonReplaceable };
}

/**
 * Creates the folders of one file's path and returns its destination.
 * Synchronous, so nothing runs between a segment's check and the next.
 */
export function prepareUploadDestination(directory: string, uploadPath: string): string {
  const segments = uploadPath.split("/");
  let current = directory;
  for (let i = 0; i < segments.length - 1; i++) {
    current = join(current, segments[i] ?? "");
    let s = lstatOrNull(current);
    if (!s) {
      try {
        mkdirSync(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      s = lstatSync(current);
    }
    if (!s.isDirectory() || s.isSymbolicLink()) throw new UploadError(`${segments.slice(0, i + 1).join("/")} is not a folder`);
  }
  return join(current, segments.at(-1) ?? "");
}

/** A failure whose message may go to the client (no server paths). */
export class UploadError extends Error {}

/** Replaces a regular file; the old one stays intact until its complete replacement is renamed over it. */
export async function replaceUploadFile(destination: string, bytes: Uint8Array): Promise<void> {
  const existing = await lstat(destination);
  if (!existing.isFile() || existing.isSymbolicLink()) throw new UploadError("Cannot replace a directory or symbolic link");
  // A private folder beside the destination keeps the rename on one filesystem.
  const staging = await mkdtemp(join(dirname(destination), ".p2w-upload-"));
  const file = join(staging, "upload");
  try {
    await writeFile(file, bytes, { flag: "wx", mode: existing.mode & 0o777 });
    await chmod(file, existing.mode & 0o777);
    // Check and rename synchronously, so nothing runs between the two.
    const current = lstatSync(destination);
    if (!current.isFile() || current.isSymbolicLink()) throw new UploadError("Cannot replace a directory or symbolic link");
    renameSync(file, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Writes a new file; `wx` refuses whatever appeared there since, a link included. */
export async function writeNewUploadFile(destination: string, bytes: Uint8Array): Promise<void> {
  try {
    await writeFile(destination, bytes, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new UploadError("Already exists");
    throw error;
  }
}
