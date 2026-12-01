// Uploads into a project folder (from Pi Web's lib/file-upload.ts). Each file
// goes to its path inside the upload folder (a dropped folder keeps its
// subfolders). Folders are created one segment at a time with `lstat`, so a
// link on the way is refused rather than followed out of the roots.
import { chmod, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { lstatSync, mkdirSync, renameSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";

export const UPLOAD_CONFLICT_STRATEGIES = ["error", "overwrite", "skip"] as const;
export type UploadConflictStrategy = (typeof UPLOAD_CONFLICT_STRATEGIES)[number];

export interface UploadTargetInspection {
  conflicts: string[];
  nonReplaceable: string[];
}

/**
 * `.git` is never listed, so nothing the explorer shows is it or inside it.
 * Compared as a case-insensitive disk (macOS) would: `.GIT` is the same folder there.
 */
export function isGitName(name: string): boolean {
  return name.replace(/[. ]+$/, "").toLowerCase() === ".git";
}

function invalidNameError(name: string): string | null {
  if (!name || name === "." || name === ".." || name.includes("\0")) return `Invalid file name: ${name || "(empty)"}`;
  return null;
}

/** One entry name (no path), for a new folder or a rename. */
export function validateEntryName(name: string): string | null {
  const invalid = invalidNameError(name);
  if (invalid) return invalid;
  if (name.includes("/") || basename(name) !== name) return `File names must not contain a path: ${name}`;
  if (isGitName(name)) return `Cannot use the name ${name}`;
  return null;
}

/**
 * Checks each file's path inside the upload folder: relative, `/`-separated,
 * no empty, `.` or `..` segment, no `.git`, no duplicates, and no path that is
 * also another one's folder (one of the two could never be written).
 */
export function validateUploadPaths(paths: readonly string[]): string | null {
  if (paths.length === 0) return "No files selected";
  const seen = new Set<string>();
  const folders = new Set<string>();
  for (const uploadPath of paths) {
    // A backslash is a Windows separator in what a browser sends; never part of a name here.
    if (uploadPath.startsWith("/") || uploadPath.includes("\\")) return `Upload paths must be relative: ${uploadPath}`;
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
    const stat = lstatOrNull(current);
    if (!stat || !stat.isDirectory()) return null;
  }
  return join(current, segments[segments.length - 1] as string);
}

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
 * Creates the folders of one file's path, one segment at a time, and returns
 * the file's destination. A segment that is a file or a link is refused.
 * Synchronous, so nothing runs between a segment's check and the next one.
 */
export function prepareUploadDestination(directory: string, uploadPath: string): string {
  const segments = uploadPath.split("/");
  let current = directory;
  for (let index = 0; index < segments.length - 1; index += 1) {
    current = join(current, segments[index] as string);
    let stat = lstatOrNull(current);
    if (!stat) {
      try {
        mkdirSync(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      stat = lstatSync(current);
    }
    if (!stat.isDirectory()) throw new UploadError(`${segments.slice(0, index + 1).join("/")} is not a folder`);
  }
  return join(current, segments[segments.length - 1] as string);
}

/** A failure whose message may go to the browser (no server paths in it). */
export class UploadError extends Error {}

/** Writes a new file; `wx` refuses whatever appeared there since the check, a link included. */
export async function writeNewUploadFile(destination: string, bytes: Uint8Array): Promise<void> {
  await writeFile(destination, bytes, { flag: "wx" });
}

/** Replaces a regular file, keeping the old one intact until its complete replacement is renamed over it. */
export async function replaceUploadFile(destination: string, bytes: Uint8Array): Promise<void> {
  const stat = await lstat(destination);
  if (!stat.isFile()) throw new UploadError("Cannot replace a directory or symbolic link");
  // Beside the destination: the rename stays on one filesystem, and the staging file is ours.
  const staging = await mkdtemp(join(dirname(destination), ".p2w-upload-"));
  const stagingFile = join(staging, "upload");
  try {
    await writeFile(stagingFile, bytes, { flag: "wx", mode: stat.mode & 0o777 });
    await chmod(stagingFile, stat.mode & 0o777);
    // Checked and renamed with nothing awaited between them.
    const current = lstatSync(destination);
    if (!current.isFile()) throw new UploadError("Cannot replace a directory or symbolic link");
    renameSync(stagingFile, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
