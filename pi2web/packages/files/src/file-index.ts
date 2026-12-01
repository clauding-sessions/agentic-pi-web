// The composer's @-mention file list for one folder: `git ls-files` inside a
// work tree (what Git does not ignore, like the pi TUI's fd), else a
// breadth-first walk that skips the generated names. Both are capped, and a
// listing is reused for a few seconds: the menu asks on every keystroke.
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { isHiddenOutsideGit, listProjectFiles } from "@pi2web/git";
import { buildEntriesFromFiles, filterFileEntries, type FileIndexEntry } from "@pi2web/shared/file-fuzzy";

/** The plain answer (no query) is the browser's own index; larger work trees search on the server. */
export const MAX_INDEX_FILES = 5000;
const GIT_HARD_CAP = 200_000;
const WALK_HARD_CAP = 50_000;
const MAX_WALK_DEPTH = 8;
const CACHE_TTL_MS = 10_000;
const CACHE_MAX_ENTRIES = 20;

export interface FileListing {
  files: string[];
  /** Even the hard cap was exceeded. */
  hardTruncated: boolean;
}

async function listWithWalk(cwd: string): Promise<FileListing> {
  const files: string[] = [];
  // Breadth first, so shallow files win when the cap cuts the listing.
  const queue: Array<{ abs: string; rel: string; depth: number }> = [{ abs: cwd, rel: "", depth: 0 }];
  for (let next = queue.shift(); next; next = queue.shift()) {
    let dirents: Dirent[];
    try {
      dirents = await readdir(next.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      if (isHiddenOutsideGit(d.name)) continue;
      const rel = next.rel ? `${next.rel}/${d.name}` : d.name;
      // Links are not followed: a walk must stay inside the folder.
      if (d.isDirectory()) {
        if (next.depth + 1 <= MAX_WALK_DEPTH) queue.push({ abs: join(next.abs, d.name), rel, depth: next.depth + 1 });
      } else if (d.isFile()) {
        if (files.length >= WALK_HARD_CAP) return { files, hardTruncated: true };
        files.push(rel);
      }
    }
  }
  return { files, hardTruncated: false };
}

interface CacheEntry {
  listing: FileListing;
  entries?: FileIndexEntry[];
  expiresAt: number;
}

export function buildFileIndex(env: NodeJS.ProcessEnv) {
  const cache = new Map<string, CacheEntry>();

  async function listing(cwd: string): Promise<CacheEntry> {
    const now = Date.now();
    const cached = cache.get(cwd);
    if (cached && cached.expiresAt > now) return cached;
    const git = await listProjectFiles(cwd, env);
    const fresh: CacheEntry = {
      listing: git ? { files: git.slice(0, GIT_HARD_CAP), hardTruncated: git.length > GIT_HARD_CAP } : await listWithWalk(cwd),
      expiresAt: now + CACHE_TTL_MS,
    };
    for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key);
    if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
    cache.set(cwd, fresh);
    return fresh;
  }

  return {
    /** Without a query: the first files and whether there are more. */
    async files(cwd: string): Promise<{ files: string[]; truncated: boolean }> {
      const { listing: l } = await listing(cwd);
      return { files: l.files.slice(0, MAX_INDEX_FILES), truncated: l.hardTruncated || l.files.length > MAX_INDEX_FILES };
    },
    /** Ranked against the whole listing, so deep files of a large work tree are found. */
    async search(cwd: string, query: string): Promise<FileIndexEntry[]> {
      const entry = await listing(cwd);
      entry.entries ??= buildEntriesFromFiles(entry.listing.files);
      return filterFileEntries(entry.entries, query);
    },
  };
}
