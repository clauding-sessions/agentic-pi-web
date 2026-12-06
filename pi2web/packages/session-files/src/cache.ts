// Whole-file reads, kept while the file is unchanged (size, mtime, inode): the
// history, context and entry routes read the same session again and again.
// Parsed entries hold about the file's size in memory, so the cache is bounded
// by count and by summed size, and a file over MAX_FILE_BYTES is never kept
// (it would push everything else out). Read-only views: callers never mutate
// what they get (Pi Web's lib/session-reader.ts did the same for the SDK's
// SessionManager).
import { fingerprint, readSessionFile, type SessionContents } from "./files.ts";

export const CACHE_LIMITS = { maxEntries: 12, maxTotalBytes: 256 * 1024 * 1024, maxFileBytes: 64 * 1024 * 1024 };

interface Cached {
  contents: SessionContents;
  key: string;
  bytes: number;
}

const cache = new Map<string, Cached>();

/** The session file's contents, from the cache when the file has not changed since. */
export async function readSessionCached(path: string): Promise<SessionContents> {
  const fp = await fingerprint(path);
  if (!fp) {
    cache.delete(path);
    return readSessionFile(path);
  }
  const key = `${fp.size}:${fp.mtimeMs}:${fp.ino}`;
  const hit = cache.get(path);
  if (hit?.key === key) {
    cache.delete(path);
    cache.set(path, hit);
    return hit.contents;
  }
  const contents = await readSessionFile(path);
  cache.delete(path);
  if (fp.size <= CACHE_LIMITS.maxFileBytes) {
    cache.set(path, { contents, key, bytes: fp.size });
    let total = 0;
    for (const entry of cache.values()) total += entry.bytes;
    for (const [oldest, entry] of cache) {
      if (cache.size <= CACHE_LIMITS.maxEntries && total <= CACHE_LIMITS.maxTotalBytes) break;
      cache.delete(oldest);
      total -= entry.bytes;
    }
  }
  return contents;
}

/** Forgets one file (deleted, renamed) or all. */
export function invalidateSessionCache(path?: string): void {
  if (path === undefined) cache.clear();
  else cache.delete(path);
}
