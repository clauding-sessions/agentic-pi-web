// The project's files for the composer's `@` completion: what git lists
// (tracked and untracked, without the ignored), else a bounded walk that skips
// the name list. Listings are kept for 10 s per folder: the menu asks on every
// open and searches on every keystroke.
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { runGit } from "@pi2web/git";
import { buildEntriesFromFiles, filterFileEntries, type FileIndexEntry } from "@pi2web/shared/file-fuzzy";
import { isHiddenOutsideGit } from "./listing.ts";

/** The plain answer (the browser filters it itself). */
export const MAX_INDEX_FILES = 5000;
const GIT_HARD_CAP = 200_000;
const WALK_HARD_CAP = 50_000;
const MAX_WALK_DEPTH = 8;
const CACHE_TTL_MS = 10_000;
const CACHE_MAX_ENTRIES = 20;

interface Listing {
  files: string[];
  /** Even the hard cap was exceeded. */
  hardTruncated: boolean;
  entries?: FileIndexEntry[];
  expiresAt: number;
}

async function listWithGit(cwd: string): Promise<Omit<Listing, "expiresAt"> | null> {
  const result = await runGit(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    timeoutMs: 10_000,
    maxBytes: 64 * 1024 * 1024,
    readOnly: true,
  });
  if (result.code !== 0) return null;
  // --cached lists a path once per index stage: a merge conflict would show it two or three times.
  const all = [...new Set<string>(result.stdout.split("\0").filter(Boolean))];
  return { files: all.slice(0, GIT_HARD_CAP), hardTruncated: all.length > GIT_HARD_CAP };
}

/** Breadth first, so shallow files win when the cap cuts the listing. */
async function listWithWalk(cwd: string): Promise<Omit<Listing, "expiresAt">> {
  const files: string[] = [];
  const queue = [{ abs: cwd, rel: "", depth: 0 }];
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

export class FileIndex {
  private readonly cache = new Map<string, Listing>();

  private async listing(cwd: string): Promise<Listing> {
    const now = Date.now();
    const cached = this.cache.get(cwd);
    if (cached && cached.expiresAt > now) return cached;
    const listing = { ...((await listWithGit(cwd)) ?? (await listWithWalk(cwd))), expiresAt: now + CACHE_TTL_MS };
    for (const [key, entry] of this.cache) if (entry.expiresAt <= now) this.cache.delete(key);
    if (this.cache.size >= CACHE_MAX_ENTRIES) this.cache.clear();
    this.cache.set(cwd, listing);
    return listing;
  }

  /** Without a query the first files; with one, the best matches from the whole listing. */
  async query(cwd: string, query: string): Promise<{ files: string[]; truncated: boolean } | { matches: FileIndexEntry[] }> {
    const listing = await this.listing(cwd);
    if (query) {
      listing.entries ??= buildEntriesFromFiles(listing.files);
      return { matches: filterFileEntries(listing.entries, query) };
    }
    return { files: listing.files.slice(0, MAX_INDEX_FILES), truncated: listing.hardTruncated || listing.files.length > MAX_INDEX_FILES };
  }
}
