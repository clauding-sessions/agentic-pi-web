// The explorer's writes besides uploads: new folder, move or rename, delete.
// Every folder passes `managedDirectory()` (uploads too), and an entry is
// handled by name inside its real parent, so a link is moved or deleted
// itself, never what it points to.
import { lstatSync, renameSync, type Stats } from "node:fs";
import { lstat, mkdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { FileAccessError, accessDenied, isPlainAbsolutePath, isWithin, type FileRoots } from "./roots.ts";
import { entryNameError, isGitName } from "./upload.ts";

/** Refuses `.git` and anything inside it, below the deepest root that holds the path. */
function refuseGitPath(target: string, roots: readonly string[]): void {
  const root = roots.filter((r) => isWithin(target, r)).sort((a, b) => b.length - a.length)[0] ?? "/";
  if (relative(root, target).split("/").some(isGitName)) throw new FileAccessError(403, "Cannot change .git");
}

function entryName(name: unknown): string {
  if (typeof name !== "string") throw new FileAccessError(400, "name must be a string");
  const error = entryNameError(name);
  if (error) throw new FileAccessError(400, error);
  return name;
}

/** The real path of a folder inside the allowed folders, never `.git` or inside it. */
export async function managedDirectory(directory: string, roots: FileRoots): Promise<string> {
  if (!isPlainAbsolutePath(directory)) throw accessDenied();
  const all = await roots.list();
  // Checked as asked first: `.GIT` on a case-sensitive disk is refused, not "not found".
  refuseGitPath(resolve(directory), all);
  const s = await stat(directory).catch(() => undefined);
  if (!s) throw new FileAccessError(404, "Folder not found");
  if (!s.isDirectory()) throw new FileAccessError(400, "Not a folder");
  const real = await roots.locate(directory, all);
  if (real === undefined) throw accessDenied();
  refuseGitPath(real, await roots.realRoots(all));
  return real;
}

async function managedEntry(entryPath: string, roots: FileRoots): Promise<{ path: string; stat: Stats }> {
  const name = basename(entryPath);
  if (isGitName(name)) throw new FileAccessError(403, "Cannot change .git");
  const parent = await managedDirectory(dirname(entryPath), roots);
  const path = join(parent, name);
  const s = await lstat(path).catch(() => undefined);
  if (!s) throw new FileAccessError(404, "Not found");
  // A project folder, or one holding a project (a worktree below it), belongs to the sidebar.
  if (s.isDirectory() && (await roots.realRoots()).some((root) => isWithin(root, path))) {
    throw new FileAccessError(403, "Cannot change a folder that holds a project");
  }
  return { path, stat: s };
}

export async function createDirectory(parent: string, name: unknown, roots: FileRoots): Promise<string> {
  const target = join(await managedDirectory(parent, roots), entryName(name));
  try {
    await mkdir(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new FileAccessError(409, `${basename(target)} already exists`);
    throw error;
  }
  return target;
}

const fold = (value: string) => value.normalize("NFC").toLowerCase();

/** Moves an entry into `destination` under `name`; a rename keeps the folder. Never replaces. */
export async function moveEntry(source: string, destination: string, name: unknown, roots: FileRoots): Promise<string> {
  const entry = await managedEntry(source, roots);
  const directory = await managedDirectory(destination, roots);
  const target = join(directory, entryName(name));
  if (target === entry.path) return target;
  if (entry.stat.isDirectory() && isWithin(directory, entry.path)) throw new FileAccessError(400, "Cannot move a folder into itself");
  // From here to the rename nothing is awaited: rename() would replace what appeared meanwhile.
  let existing: Stats | null;
  try {
    existing = lstatSync(target);
  } catch {
    existing = null;
  }
  // On a case-insensitive disk `a` → `A` finds the entry itself. Only a name
  // that differs in case or Unicode form can be the entry itself; another name
  // on the same inode is a hard link, and rename() onto it does nothing.
  const sameEntry =
    existing !== null && existing.ino === entry.stat.ino && existing.dev === entry.stat.dev && fold(target) === fold(entry.path);
  if (existing && !sameEntry) throw new FileAccessError(409, `${basename(target)} already exists there`);
  try {
    renameSync(entry.path, target);
  } catch (error) {
    // Across disks a move is a copy and a delete, which the explorer does not do.
    if ((error as NodeJS.ErrnoException).code === "EXDEV") throw new FileAccessError(400, "Cannot move between disks");
    throw error;
  }
  return target;
}

/** Deletes an entry (a folder with its contents). There is no trash. */
export async function deleteEntry(source: string, roots: FileRoots): Promise<void> {
  const entry = await managedEntry(source, roots);
  await rm(entry.path, { recursive: entry.stat.isDirectory() });
}
