// The explorer's writes besides uploads: new folder, move or rename, delete.
// Every path goes through the allowed folders as uploads do, and an entry is
// always handled by name inside its real parent, so a link is moved or
// deleted itself, never what it points to.
// `fs` as an object: a test replaces `renameSync` to fail across disks.
import fs, { lstatSync, realpathSync, statSync, type Stats } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { FileError, errnoCode } from "./errors.ts";
import { hasParentSegment, isWithinRoot, isWithinRoots, realRoots } from "./paths.ts";
import { isGitName, validateEntryName } from "./upload.ts";

/** Refuses `.git` or a path inside one, below the deepest root that holds the path. */
function refuseGitPath(target: string, roots: Iterable<string>): void {
  let root = "";
  for (const candidate of roots) {
    if (candidate.length > root.length && isWithinRoot(target, candidate)) root = candidate;
  }
  if (relative(root, target).split("/").some(isGitName)) throw new FileError(403, "Cannot change .git");
}

function checkedName(name: string): string {
  const error = validateEntryName(name);
  if (error) throw new FileError(400, error);
  if (isGitName(name)) throw new FileError(400, `Cannot use the name ${name}`);
  return name;
}

/** A folder inside the allowed folders, checked as asked and again after resolving links; its real path. */
export function resolveManagedDirectory(directory: string, roots: Set<string>): string {
  if (!directory.startsWith("/") || hasParentSegment(directory) || !isWithinRoots(directory, roots)) {
    throw new FileError(403, "Access denied");
  }
  refuseGitPath(resolve(directory), roots);
  let stat: Stats;
  try {
    stat = statSync(directory);
  } catch {
    throw new FileError(404, "Folder not found");
  }
  if (!stat.isDirectory()) throw new FileError(400, "Not a folder");
  const real = realpathSync(directory);
  const rootsReal = realRoots(roots);
  if (!isWithinRoots(real, rootsReal)) throw new FileError(403, "Access denied");
  refuseGitPath(real, rootsReal);
  return real;
}

function resolveManagedEntry(entryPath: string, roots: Set<string>): { path: string; stat: Stats } {
  const name = basename(entryPath);
  if (isGitName(name)) throw new FileError(403, "Cannot change .git");
  const parent = resolveManagedDirectory(dirname(entryPath), roots);
  const resolved = join(parent, name);
  let stat: Stats;
  try {
    stat = lstatSync(resolved);
  } catch {
    throw new FileError(404, "Not found");
  }
  // A project folder, or one holding a project (a worktree below it), belongs to the sidebar.
  if (stat.isDirectory()) {
    for (const root of realRoots(roots)) {
      if (isWithinRoot(root, resolved)) throw new FileError(403, "Cannot change a folder that holds a project");
    }
  }
  return { path: resolved, stat };
}

export async function createDirectory(parent: string, name: string, roots: Set<string>): Promise<string> {
  const target = join(resolveManagedDirectory(parent, roots), checkedName(name));
  try {
    await mkdir(target);
  } catch (error) {
    if (errnoCode(error) === "EEXIST") throw new FileError(409, `${basename(target)} already exists`);
    throw error;
  }
  return target;
}

const foldName = (value: string) => value.normalize("NFC").toLowerCase();

/** Moves an entry into `destination` under `name`; a rename keeps the folder. */
export async function moveEntry(source: string, destination: string, name: string, roots: Set<string>): Promise<string> {
  const entry = resolveManagedEntry(source, roots);
  const directory = resolveManagedDirectory(destination, roots);
  const target = join(directory, checkedName(name));
  if (target === entry.path) return target;
  if (entry.stat.isDirectory() && isWithinRoot(directory, entry.path)) throw new FileError(400, "Cannot move a folder into itself");
  let existing: Stats | null;
  try {
    existing = lstatSync(target);
  } catch {
    existing = null;
  }
  // On a case-insensitive disk `a` → `A` finds the entry itself; that rename is
  // allowed. Another name on the same inode is a hard link, and rename() onto
  // it would do nothing and report success.
  const sameEntry = existing !== null && existing.ino === entry.stat.ino && existing.dev === entry.stat.dev && foldName(target) === foldName(entry.path);
  if (existing && !sameEntry) throw new FileError(409, `${basename(target)} already exists there`);
  // rename() replaces a file, so the check above and the rename run with nothing awaited between.
  try {
    fs.renameSync(entry.path, target);
  } catch (error) {
    if (errnoCode(error) === "EXDEV") throw new FileError(400, "Cannot move between disks");
    throw error;
  }
  return target;
}

export async function deleteEntry(source: string, roots: Set<string>): Promise<void> {
  const entry = resolveManagedEntry(source, roots);
  await rm(entry.path, { recursive: entry.stat.isDirectory() });
}
