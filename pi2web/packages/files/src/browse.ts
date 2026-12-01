// The folder picker's browser (from Pi Web's lib/directory-browser.ts): the
// readable subfolders of any folder, and one new child. Choosing a folder to
// work in is the user's call, so this reaches the whole filesystem the server
// user can read; it lists names only, never files (S7, PLAN §8 E18).
import { mkdir, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export interface BrowsableDirectory {
  name: string;
  path: string;
}

/** `~` and `~/…` from the server user's home; anything else resolved. */
export function normalizeDirectory(directory: string, home = homedir()): string {
  if (directory === "~") return home;
  if (directory.startsWith("~/")) return resolve(home, directory.slice(2));
  return resolve(directory);
}

export function parentDirectory(directory: string): string | null {
  const parent = dirname(directory);
  return parent === directory ? null : parent;
}

/** The folder's real path; throws when it does not exist. */
export async function resolveDirectory(directory: string, home?: string): Promise<string> {
  return realpath(normalizeDirectory(directory, home));
}

export function isValidDirectoryName(name: string): boolean {
  return Boolean(name) && name !== "." && name !== ".." && !/[\\/\0]/.test(name);
}

export class BrowseError extends Error {}

/** Creates one direct child of `parent`; returns its real path. */
export async function createChildDirectory(parent: string, name: string): Promise<string> {
  const directoryName = name.trim();
  if (!isValidDirectoryName(directoryName)) throw new BrowseError("Directory name must be a single folder name");
  const resolvedParent = await resolveDirectory(parent);
  if (!(await stat(resolvedParent)).isDirectory()) throw new BrowseError("Parent path is not a directory");
  const created = join(resolvedParent, directoryName);
  await mkdir(created);
  return realpath(created);
}

/** The subfolders, links to folders included; broken or unreadable entries are left out. */
export async function listDirectories(directory: string): Promise<BrowsableDirectory[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const candidates = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) return { name: entry.name, path: entryPath };
      if (!entry.isSymbolicLink()) return null;
      try {
        return (await stat(entryPath)).isDirectory() ? { name: entry.name, path: entryPath } : null;
      } catch {
        return null;
      }
    }),
  );
  return candidates.filter((e): e is BrowsableDirectory => e !== null).sort((a, b) => a.name.localeCompare(b.name));
}
