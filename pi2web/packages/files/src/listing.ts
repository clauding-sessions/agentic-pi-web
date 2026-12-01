// One folder of the file tree. What it leaves out is visibility, never access:
// a hidden entry stays readable by its path.
import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isWithin, realOrUndefined } from "./paths.ts";

/**
 * Why an entry is left out of the default listing: `ignored` (the Git work
 * tree ignores it), `excluded` (the name list, where Git has no view),
 * `always` (`.git` and `.DS_Store`, never listed).
 */
export type HiddenReason = "ignored" | "excluded" | "always";
export type HiddenReasons = (directory: string, names: readonly string[]) => Promise<(name: string) => HiddenReason | null>;

const HIDDEN_NAMES = new Set([
  "node_modules", ".git", ".next", "dist", "build", "__pycache__",
  ".turbo", ".cache", "coverage", ".pytest_cache", ".mypy_cache",
  "target", "vendor", ".DS_Store",
]);
const HIDDEN_SUFFIXES = [".pyc"];
export const ALWAYS_HIDDEN_NAMES = new Set([".git", ".DS_Store"]);

/** The name rule for folders no Git work tree covers. */
export function isHiddenOutsideGit(name: string): boolean {
  return HIDDEN_NAMES.has(name) || HIDDEN_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** The name rule alone, for where Git is not asked. */
export const nameListReasons: HiddenReasons = async () => (name) => {
  if (ALWAYS_HIDDEN_NAMES.has(name)) return "always";
  return isHiddenOutsideGit(name) ? "excluded" : null;
};

export interface ListedEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
  hidden?: "ignored" | "excluded";
  /** A folder link that resolves outside every root: listed, but not browsable until allowed. */
  outsideLinkTarget?: string;
  /** Its target holds a root or the home folder (`/`, `~`): the explorer asks before allowing it. */
  outsideLinkEncloses?: true;
}

/** A folder by its type, or by stat for a link or an entry without type; null for a dangling link. */
export async function direntIsDirectory(dirent: Pick<Dirent, "isDirectory" | "isFile">, fullPath: string): Promise<boolean | null> {
  if (dirent.isDirectory()) return true;
  if (dirent.isFile()) return false;
  try {
    return (await stat(fullPath)).isDirectory();
  } catch {
    return null;
  }
}

export async function listDirectory(
  directory: string,
  options: { showHidden: boolean; hiddenReasons: HiddenReasons; realRoots: readonly string[] },
): Promise<ListedEntry[]> {
  const dirents = await readdir(directory, { withFileTypes: true });
  const reason = await options.hiddenReasons(directory, dirents.map((d) => d.name));
  const home = await realOrUndefined(homedir());
  const entries: ListedEntry[] = [];
  for (const d of dirents) {
    const hidden = reason(d.name);
    if (hidden === "always" || (hidden && !options.showHidden)) continue;
    const fullPath = join(directory, d.name);
    const isDir = await direntIsDirectory(d, fullPath);
    if (isDir === null) continue;
    const entry: ListedEntry = { name: d.name, isDir, size: 0, modified: "" };
    if (hidden) entry.hidden = hidden;
    // The listed folder is inside the roots after resolving links, so only an
    // entry that is a folder through stat alone (a link) can lead outside.
    if (isDir && !d.isDirectory()) {
      const target = await realOrUndefined(fullPath);
      if (target && !options.realRoots.some((root) => isWithin(target, root))) {
        entry.outsideLinkTarget = target;
        const enclosed = [...options.realRoots, ...(home ? [home] : [])];
        if (enclosed.some((p) => isWithin(p, target))) entry.outsideLinkEncloses = true;
      }
    }
    entries.push(entry);
  }
  // Folders first, then files, each alphabetically.
  return entries.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
}
