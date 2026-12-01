// The tree's writes besides uploads: new folder, move or rename, delete. The
// folder check is the one uploads use, so the write paths cannot drift. An
// entry is handled by name inside its real parent, so a link is moved or
// deleted itself, never its target. `.git` is never touched, and neither is a
// folder that is or holds a root (a worktree under the project).
import { lstatSync, renameSync } from "node:fs";
import { mkdir, realpath, rm, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { FileError, hasParentSegment, isWithin } from "./paths.ts";
import type { FileScope } from "./scope.ts";
import { withinAny } from "./scope.ts";
import { invalidNameError, isGitName } from "./upload.ts";

/** Refuses `.git` or anything in it, below the deepest root holding `target`. */
function refuseGitPath(target: string, roots: readonly string[]): void {
  let root = "";
  for (const candidate of roots) if (candidate.length > root.length && isWithin(target, candidate)) root = candidate;
  if (relative(root, target).split("/").some(isGitName)) throw new FileError(403, "Cannot change .git");
}

function entryName(name: unknown): string {
  if (typeof name !== "string" || invalidNameError(name)) throw new FileError(400, "Invalid name");
  if (isGitName(name)) throw new FileError(400, `Cannot use the name ${name}`);
  return name;
}

/** A folder inside the roots, lexically and once links are resolved; its real path. */
export async function resolveManagedDirectory(scope: FileScope, directory: string): Promise<string> {
  const roots = await scope.roots();
  if (hasParentSegment(directory) || !withinAny(directory, roots)) throw new FileError(403, "Access denied");
  refuseGitPath(resolve(directory), roots);
  let info: Stats;
  try {
    info = await stat(directory);
  } catch {
    throw new FileError(404, "Folder not found");
  }
  if (!info.isDirectory()) throw new FileError(400, "Not a folder");
  const real = await realpath(directory);
  const realRoots = await scope.realRoots();
  if (!withinAny(real, realRoots)) throw new FileError(403, "Access denied");
  refuseGitPath(real, realRoots);
  return real;
}

async function resolveManagedEntry(scope: FileScope, entryPath: string): Promise<{ path: string; info: Stats }> {
  const name = basename(entryPath);
  if (isGitName(name)) throw new FileError(403, "Cannot change .git");
  const parent = await resolveManagedDirectory(scope, dirname(entryPath));
  const path = join(parent, name);
  let info: Stats;
  try {
    info = lstatSync(path);
  } catch {
    throw new FileError(404, "Not found");
  }
  if (info.isDirectory() && (await scope.realRoots()).some((root) => isWithin(root, path))) {
    throw new FileError(403, "Cannot change a folder that holds a project");
  }
  return { path, info };
}

export async function createDirectory(scope: FileScope, parent: string, name: unknown): Promise<string> {
  const target = join(await resolveManagedDirectory(scope, parent), entryName(name));
  try {
    await mkdir(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new FileError(409, `${basename(target)} already exists`);
    throw error;
  }
  return target;
}

const fold = (value: string) => value.normalize("NFC").toLowerCase();

/** Moves an entry into `destination` under `name`; a rename keeps its folder. Never replaces. */
export async function moveEntry(scope: FileScope, source: string, destination: string, name: unknown): Promise<string> {
  const entry = await resolveManagedEntry(scope, source);
  const directory = await resolveManagedDirectory(scope, destination);
  const target = join(directory, entryName(name));
  if (target === entry.path) return target;
  if (entry.info.isDirectory() && isWithin(directory, entry.path)) throw new FileError(400, "Cannot move a folder into itself");
  let existing: Stats | null;
  try {
    existing = lstatSync(target);
  } catch {
    existing = null;
  }
  // On a case-insensitive disk `a` → `A` finds the entry itself: allowed. Only
  // a name that differs in case (or Unicode form) can be the entry itself;
  // another name on the same inode is a hard link, and rename() onto it would
  // do nothing and report success.
  const sameEntry = existing !== null && existing.ino === entry.info.ino && existing.dev === entry.info.dev && fold(target) === fold(entry.path);
  if (existing && !sameEntry) throw new FileError(409, `${basename(target)} already exists there`);
  // rename() replaces, so the check above and the rename have nothing awaited between them.
  try {
    renameSync(entry.path, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EXDEV") throw new FileError(400, "Cannot move between disks");
    throw error;
  }
  return target;
}

/** Deletes an entry (a folder with everything in it). There is no trash. */
export async function deleteEntry(scope: FileScope, source: string): Promise<void> {
  const entry = await resolveManagedEntry(scope, source);
  await rm(entry.path, { recursive: entry.info.isDirectory() });
}
