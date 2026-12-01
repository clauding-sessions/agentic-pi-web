// A session's active time, for the Session Info panel: estimated from the
// append-only session file, as Pi Web did (lib/session-timing.ts). Gaps that
// end at a user message or a `!` command (whose entry has only its finish
// time) are the human's idle time and do not count.
import { stat } from "node:fs/promises";
import { readSessionFile, type SessionEntry } from "./session-files.ts";

const TIMED = new Set(["message", "compaction", "branch_summary", "custom_message"]);

export function computeSessionTotalActiveMs(entries: readonly SessionEntry[]): number {
  let total = 0;
  let previous: number | undefined;
  for (const entry of entries) {
    if (!TIMED.has(entry.type)) continue;
    const time = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
    if (!Number.isFinite(time)) continue;
    const role = entry.type === "message" ? entry.message?.role : undefined;
    if (role !== "user" && role !== "bashExecution" && previous !== undefined && time > previous) total += time - previous;
    previous = time;
  }
  return total;
}

/** The last result per file, until the file changes: the panel polls it while a run goes. */
const cache = new Map<string, { size: number; mtimeMs: number; totalActiveMs: number }>();
const CACHE_MAX = 64;

/** The active time of the session in `path`; undefined while pi has not written the file. */
export async function sessionTotalActiveMs(path: string | undefined): Promise<number | undefined> {
  if (!path) return undefined;
  try {
    const { size, mtimeMs } = await stat(path);
    const hit = cache.get(path);
    if (hit && hit.size === size && hit.mtimeMs === mtimeMs) return hit.totalActiveMs;
    const totalActiveMs = computeSessionTotalActiveMs((await readSessionFile(path)).entries);
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(path, { size, mtimeMs, totalActiveMs });
    return totalActiveMs;
  } catch {
    return undefined;
  }
}
