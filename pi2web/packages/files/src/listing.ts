// One folder of the explorer: folders first, then files, by name. Entries Git
// ignores (or the name list hides, outside Git) only with `showHidden`, and
// then marked; `.git` and `.DS_Store` never.
import { statSync, type Dirent } from "node:fs";
import { opendir } from "node:fs/promises";
import { join } from "node:path";
import { fileTreeHiddenReasons, type FileTreeHiddenReason } from "@pi2web/git";
import { FileError } from "./errors.ts";
import { withOutsideLinkTargets } from "./linked-directory.ts";

/** A folder with more entries is cut off: the browser could not render it anyway. */
export const MAX_LIST_ENTRIES = 20_000;

export interface ListedEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
  hidden?: Exclude<FileTreeHiddenReason, "always">;
  outsideLinkTarget?: string;
  outsideLinkEncloses?: true;
}

/** Whether an entry is a folder, with `stat` only for links and filesystems without types. */
export function direntIsDirectory(dirent: Pick<Dirent, "isDirectory" | "isFile">, fullPath: string): boolean | null {
  if (dirent.isDirectory()) return true;
  if (dirent.isFile()) return false;
  try {
    return statSync(fullPath).isDirectory();
  } catch {
    return null;
  }
}

export async function listDirectory(
  directory: string,
  options: { roots: Set<string>; showHidden: boolean; env: NodeJS.ProcessEnv },
): Promise<{ entries: ListedEntry[]; truncated: boolean }> {
  const dirents: Dirent[] = [];
  let truncated = false;
  try {
    for await (const dirent of await opendir(directory)) {
      if (dirents.length >= MAX_LIST_ENTRIES) {
        truncated = true;
        break;
      }
      dirents.push(dirent);
    }
  } catch {
    throw new FileError(403, "Cannot read this folder");
  }
  const hiddenReason = await fileTreeHiddenReasons(directory, dirents.map((d) => d.name), options.env);
  const entries = dirents
    .flatMap((d): ListedEntry[] => {
      const hidden = hiddenReason(d.name);
      if (hidden === "always" || (hidden && !options.showHidden)) return [];
      const isDir = direntIsDirectory(d, join(directory, d.name));
      if (isDir === null) return [];
      const entry: ListedEntry = { name: d.name, isDir, size: 0, modified: "" };
      return [hidden ? { ...entry, hidden } : entry];
    })
    .sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
  return { entries: withOutsideLinkTargets(directory, entries, dirents, options.roots), truncated };
}
