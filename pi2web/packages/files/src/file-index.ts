// The `@` index of a project: its files, relative and `/`-separated. Inside
// a Git work tree Git lists them (what pi's TUI offers too, through fd and
// .gitignore); elsewhere a breadth-first walk with the file tree's name list,
// so shallow files win when a cap cuts it. Listings are kept 10 s per folder:
// the `@` menu asks on every open and searches on every key.
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { buildEntriesFromFiles, filterFileEntries, type FileIndexEntry } from "@pi2web/shared/file-fuzzy";
import { isHiddenOutsideGit } from "./listing.ts";

/** Most files the plain index sends; a search ranks the whole listing. */
export const INDEX_MAX_FILES = 5000;
const WALK_HARD_CAP = 50_000;
const MAX_WALK_DEPTH = 8;
const CACHE_TTL_MS = 10_000;
const CACHE_MAX_ENTRIES = 20;

export interface FileListing {
  files: string[];
  /** Even the listing's own cap was reached. */
  hardTruncated: boolean;
}

/** Lists a Git work tree's files; null outside one or when git fails. */
export type GitLister = (cwd: string) => Promise<FileListing | null>;

export async function walkFiles(cwd: string): Promise<FileListing> {
  const files: string[] = [];
  const queue: { abs: string; rel: string; depth: number }[] = [{ abs: cwd, rel: "", depth: 0 }];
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
      // Links are not followed: a link to `/` would walk the disk.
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

export class FileIndex {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly gitLister: GitLister | undefined;

  constructor(gitLister?: GitLister) {
    this.gitLister = gitLister;
  }

  private async listing(cwd: string): Promise<CacheEntry> {
    const now = Date.now();
    const cached = this.cache.get(cwd);
    if (cached && cached.expiresAt > now) return cached;
    const listing = (await this.gitLister?.(cwd)) ?? (await walkFiles(cwd));
    for (const [key, entry] of this.cache) if (entry.expiresAt <= now) this.cache.delete(key);
    if (this.cache.size >= CACHE_MAX_ENTRIES) this.cache.clear();
    const entry = { listing, expiresAt: now + CACHE_TTL_MS };
    this.cache.set(cwd, entry);
    return entry;
  }

  /** The plain index for the client to filter: the first INDEX_MAX_FILES files. */
  async files(cwd: string): Promise<{ files: string[]; truncated: boolean }> {
    const { listing } = await this.listing(cwd);
    return { files: listing.files.slice(0, INDEX_MAX_FILES), truncated: listing.hardTruncated || listing.files.length > INDEX_MAX_FILES };
  }

  /** A search against the whole listing, so a deep file of a large project is found too. */
  async search(cwd: string, query: string): Promise<{ matches: FileIndexEntry[] }> {
    const cached = await this.listing(cwd);
    cached.entries ??= buildEntriesFromFiles(cached.listing.files);
    return { matches: filterFileEntries(cached.entries, query) };
  }
}
