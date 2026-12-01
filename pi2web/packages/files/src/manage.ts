// The explorer's writes besides uploads: new folder, move or rename, delete
// (from Pi Web's lib/file-manage.ts). Every path goes through the allow-list
// as uploads do, and an entry is handled by name inside its real parent, so a
// link is moved or deleted itself, never what it points to.
import { lstatSync, realpathSync, renameSync, statSync, type Stats } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { hasParentDirectorySegment, isPathWithinRoots, resolveRealRoots } from "./paths.ts";
import { isGitName, validateEntryName } from "./upload.ts";

/** A refusal whose message may go to the browser. */
export class FileManageError extends Error {
  readonly status: 400 | 403 | 404 | 409;
  constructor(status: 400 | 403 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

/** Refuses `.git` or anything inside one, below the deepest root holding the path. */
function refuseGitPath(target: string, roots: Iterable<string>): void {
  let root = "";
  for (const candidate of roots) {
    if (candidate.length > root.length && isPathWithinRoots(target, [candidate])) root = candidate;
  }
  if (relative(root, target).split("/").some(isGitName)) throw new FileManageError(403, "Cannot change .git");
}

function checkedName(name: string): string {
  const error = validateEntryName(name);
  if (error) throw new FileManageError(400, error);
  return name;
}

/** A folder inside the roots, lexically and after resolving links; returns its real path. */
export async function resolveManagedDirectory(directory: string, roots: Set<string>): Promise<string> {
  if (hasParentDirectorySegment(directory) || !isPathWithinRoots(directory, roots)) throw new FileManageError(403, "Access denied");
  refuseGitPath(resolve(directory), roots);
  let stat: Stats;
  try {
    stat = statSync(directory);
  } catch {
    throw new FileManageError(404, "Folder not found");
  }
  if (!stat.isDirectory()) throw new FileManageError(400, "Not a folder");
  const realDirectory = realpathSync(directory);
  const realRoots = await resolveRealRoots(roots);
  if (!isPathWithinRoots(realDirectory, realRoots)) throw new FileManageError(403, "Access denied");
  refuseGitPath(realDirectory, realRoots);
  return realDirectory;
}

async function resolveManagedEntry(entryPath: string, roots: Set<string>): Promise<{ path: string; stat: Stats }> {
  const name = basename(entryPath);
  if (isGitName(name)) throw new FileManageError(403, "Cannot change .git");
  const parent = await resolveManagedDirectory(dirname(entryPath), roots);
  const resolved = join(parent, name);
  let stat: Stats;
  try {
    stat = lstatSync(resolved);
  } catch {
    throw new FileManageError(404, "Not found");
  }
  // A project folder, or one holding one (a worktree under the project), belongs to the sidebar.
  if (stat.isDirectory()) {
    for (const root of await resolveRealRoots(roots)) {
      if (isPathWithinRoots(root, [resolved])) throw new FileManageError(403, "Cannot change a folder that holds a project");
    }
  }
  return { path: resolved, stat };
}

const foldName = (value: string) => value.normalize("NFC").toLowerCase();

export async function createDirectory(parent: string, name: string, roots: Set<string>): Promise<string> {
  const target = join(await resolveManagedDirectory(parent, roots), checkedName(name));
  try {
    await mkdir(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new FileManageError(409, `${basename(target)} already exists`);
    throw error;
  }
  return target;
}

/** Moves an entry into `destination` under `name`; a rename keeps the destination. Never replaces. */
export async function moveEntry(source: string, destination: string, name: string, roots: Set<string>): Promise<string> {
  const entry = await resolveManagedEntry(source, roots);
  const directory = await resolveManagedDirectory(destination, roots);
  const target = join(directory, checkedName(name));
  if (target === entry.path) return target;
  if (entry.stat.isDirectory() && isPathWithinRoots(directory, [entry.path])) throw new FileManageError(400, "Cannot move a folder into itself");
  let existing: Stats | null;
  try {
    existing = lstatSync(target);
  } catch {
    existing = null;
  }
  // On a case-insensitive disk `a` → `A` finds the entry itself, and that
  // rename goes ahead. Another name on the same inode is a hard link: rename()
  // onto it would do nothing and report success.
  const sameEntry =
    existing !== null && existing.ino === entry.stat.ino && existing.dev === entry.stat.dev && foldName(target) === foldName(entry.path);
  if (existing && !sameEntry) throw new FileManageError(409, `${basename(target)} already exists there`);
  // rename() replaces, so the check above and the rename have nothing awaited between them.
  try {
    renameSync(entry.path, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EXDEV") throw new FileManageError(400, "Cannot move between disks");
    throw error;
  }
  return target;
}

export async function deleteEntry(source: string, roots: Set<string>): Promise<void> {
  const entry = await resolveManagedEntry(source, roots);
  await rm(entry.path, { recursive: entry.stat.isDirectory() });
}
