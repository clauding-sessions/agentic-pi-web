// A folder's entries for the file tree: folders first, each with its type, and
// directory links that lead outside the allowed folders marked with their
// target, so the tree can offer "Allow browsing" instead of failing below them.
import type { Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { isWithin } from "./roots.ts";

/**
 * Why an entry is left out of the default listing: `ignored` by the Git work
 * tree, `excluded` by the name list where Git has no view, `always` for `.git`
 * and `.DS_Store`. Visibility only: hidden entries stay readable by path.
 */
export type HiddenReason = "ignored" | "excluded" | "always";
export type HiddenReasons = (directory: string, names: readonly string[]) => Promise<(name: string) => HiddenReason | null>;

const HIDDEN_NAMES = new Set([
  "node_modules", ".git", ".next", "dist", "build", "__pycache__",
  ".turbo", ".cache", "coverage", ".pytest_cache", ".mypy_cache",
  "target", "vendor", ".DS_Store",
]);
const ALWAYS_HIDDEN_NAMES = new Set([".git", ".DS_Store"]);

/** The name rule for folders no Git work tree covers. */
export function isHiddenOutsideGit(name: string): boolean {
  return HIDDEN_NAMES.has(name) || name.endsWith(".pyc");
}

export function nameListReason(name: string): HiddenReason | null {
  if (ALWAYS_HIDDEN_NAMES.has(name)) return "always";
  return isHiddenOutsideGit(name) ? "excluded" : null;
}

/** The name list alone, for where Git has no say. */
export const nameListHiddenReasons: HiddenReasons = async () => nameListReason;

export interface ListedEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
  hidden?: "ignored" | "excluded";
  /** A directory link whose real target is outside every allowed folder. */
  outsideLinkTarget?: string;
  /** That target holds an allowed folder or the home folder (`/`, `~`, a parent of the project). */
  outsideLinkEncloses?: true;
}

/** A type from the directory entry, or from `stat` for links and filesystems without types; null when it cannot be read. */
async function isDirectory(dirent: Dirent, path: string): Promise<boolean | null> {
  if (dirent.isDirectory()) return true;
  if (dirent.isFile()) return false;
  return stat(path).then((s) => s.isDirectory(), () => null);
}

export interface ListOptions {
  /** Also list what Git ignores and what the name list hides, marked with the reason. */
  showHidden: boolean;
  hiddenReasons: HiddenReasons;
  /** The allowed folders' real paths, for links that lead out. */
  realRoots: readonly string[];
  /** The user's home folder: a link to it, or to a folder above it, is confirmed before it is allowed. */
  home: string;
}

export async function listDirectory(directory: string, options: ListOptions): Promise<ListedEntry[]> {
  const dirents = await readdir(directory, { withFileTypes: true });
  const reasonOf = await options.hiddenReasons(directory, dirents.map((d) => d.name));
  const realHome = await realpath(options.home).catch(() => undefined);
  const listed = await Promise.all(
    dirents.map(async (d): Promise<ListedEntry | null> => {
      const hidden = reasonOf(d.name);
      if (hidden === "always" || (hidden && !options.showHidden)) return null;
      const path = join(directory, d.name);
      const isDir = await isDirectory(d, path);
      if (isDir === null) return null;
      const entry: ListedEntry = { name: d.name, isDir, size: 0, modified: "", ...(hidden ? { hidden } : {}) };
      // Only an entry that is a folder through `stat` (a link) can lead outside.
      if (!isDir || d.isDirectory()) return entry;
      const target = await realpath(path).catch(() => undefined);
      if (target === undefined || options.realRoots.some((root) => isWithin(target, root))) return entry;
      const encloses = [...options.realRoots, ...(realHome ? [realHome] : [])].some((inner) => isWithin(inner, target));
      return { ...entry, outsideLinkTarget: target, ...(encloses ? { outsideLinkEncloses: true as const } : {}) };
    }),
  );
  return listed
    .filter((e): e is ListedEntry => e !== null)
    .sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
}
