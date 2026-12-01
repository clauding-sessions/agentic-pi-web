// The project's file list for the composer's `@` menu (from Pi Web's
// file-index route): git's view where there is one (tracked and untracked,
// without the ignored), else a breadth-first walk that skips generated
// folders. Kept per folder for 10 s, as the menu asks on every keystroke.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { buildEntriesFromFiles, filterFileEntries, type FileIndexEntry } from "@pi2web/shared/file-fuzzy";
import { isHiddenOutsideGit, listGitFiles } from "@pi2web/git";

/** The plain answer: the client filters this list itself. */
export const MAX_INDEX_FILES = 5000;
const GIT_HARD_CAP = 200_000;
const WALK_HARD_CAP = 50_000;
const MAX_WALK_DEPTH = 8;
const CACHE_TTL_MS = 10_000;
const CACHE_MAX_ENTRIES = 20;

interface Listing {
  files: string[];
  truncated: boolean;
  entries?: FileIndexEntry[];
  until: number;
}

async function walk(cwd: string): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  // Breadth first, so shallow files win when the cap cuts the list. Links are not followed.
  const queue: { abs: string; rel: string; depth: number }[] = [{ abs: cwd, rel: "", depth: 0 }];
  for (let item = queue.shift(); item; item = queue.shift()) {
    const dirents = await readdir(item.abs, { withFileTypes: true }).catch(() => []);
    for (const d of dirents) {
      if (isHiddenOutsideGit(d.name)) continue;
      const rel = item.rel ? `${item.rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (item.depth + 1 <= MAX_WALK_DEPTH) queue.push({ abs: join(item.abs, d.name), rel, depth: item.depth + 1 });
      } else if (d.isFile()) {
        if (files.length >= WALK_HARD_CAP) return { files, truncated: true };
        files.push(rel);
      }
    }
  }
  return { files, truncated: false };
}

export class FileIndex {
  private readonly cache = new Map<string, Listing>();

  private async listing(cwd: string): Promise<Listing> {
    const now = Date.now();
    const hit = this.cache.get(cwd);
    if (hit && hit.until > now) return hit;
    const found = (await listGitFiles(cwd, GIT_HARD_CAP)) ?? (await walk(cwd));
    for (const [key, entry] of this.cache) if (entry.until <= now) this.cache.delete(key);
    if (this.cache.size >= CACHE_MAX_ENTRIES) this.cache.clear();
    const listing: Listing = { ...found, until: now + CACHE_TTL_MS };
    this.cache.set(cwd, listing);
    return listing;
  }

  /** The first files, for the client to filter. */
  async files(cwd: string): Promise<{ files: string[]; truncated: boolean }> {
    const { files, truncated } = await this.listing(cwd);
    return { files: files.slice(0, MAX_INDEX_FILES), truncated: truncated || files.length > MAX_INDEX_FILES };
  }

  /** Ranked against the whole list, so a large repository still finds deep files. */
  async search(cwd: string, query: string): Promise<FileIndexEntry[]> {
    const listing = await this.listing(cwd);
    listing.entries ??= buildEntriesFromFiles(listing.files);
    return filterFileEntries(listing.entries, query);
  }
}
