// A session's active time, for the Session Info panel: estimated from the
// append-only session file, as Pi Web did (lib/session-timing.ts). Gaps that
// end at a user message or a `!` command (whose entry has only its finish
// time) are the human's idle time and do not count.
//
// The panel polls this while a run appends to the file, so only the lines
// added since the last read are parsed; a file that shrank (rewritten) is read
// again from the start.
import { open, stat } from "node:fs/promises";
import type { SessionEntry } from "./session-files.ts";

const TIMED = new Set(["message", "compaction", "branch_summary", "custom_message"]);

interface Timing {
  total: number;
  previous: number | undefined;
}

function add(timing: Timing, entry: Pick<SessionEntry, "type" | "message"> & { timestamp?: unknown }): void {
  if (!TIMED.has(entry.type)) return;
  const time = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
  if (!Number.isFinite(time)) return;
  const role = entry.type === "message" ? entry.message?.role : undefined;
  if (role !== "user" && role !== "bashExecution" && timing.previous !== undefined && time > timing.previous) {
    timing.total += time - timing.previous;
  }
  timing.previous = time;
}

export function computeSessionTotalActiveMs(entries: readonly SessionEntry[]): number {
  const timing: Timing = { total: 0, previous: undefined };
  for (const entry of entries) add(timing, entry);
  return timing.total;
}

/** Per file: how far it was read (up to the last whole line) and the sum so far. */
const progress = new Map<string, Timing & { offset: number }>();
const PROGRESS_MAX = 64;
const CHUNK = 1024 * 1024;

/** The active time of the session in `path`; undefined while pi has not written the file. */
export async function sessionTotalActiveMs(path: string | undefined): Promise<number | undefined> {
  if (!path) return undefined;
  let file;
  try {
    const { size } = await stat(path);
    const cached = progress.get(path);
    // A copy: a read that fails halfway must not leave a sum without its offset.
    const state = cached && size >= cached.offset ? { ...cached } : { total: 0, previous: undefined, offset: 0 };
    if (size > state.offset) {
      file = await open(path, "r");
      // Split on newline bytes, so a character cut by a chunk boundary stays whole.
      let pending = Buffer.alloc(0);
      let offset = state.offset;
      const buffer = Buffer.alloc(CHUNK);
      while (offset < size) {
        const { bytesRead } = await file.read(buffer, 0, Math.min(CHUNK, size - offset), offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
        let data = Buffer.concat([pending, buffer.subarray(0, bytesRead)]);
        for (let newline = data.indexOf(0x0a); newline !== -1; newline = data.indexOf(0x0a)) {
          addLine(state, data.subarray(0, newline).toString("utf8"));
          data = data.subarray(newline + 1);
        }
        pending = Buffer.from(data);
      }
      // A line pi is still writing is read again next time.
      state.offset = offset - pending.length;
    }
    if (progress.size >= PROGRESS_MAX && !progress.has(path)) progress.clear();
    progress.set(path, state);
    return state.total;
  } catch {
    return undefined;
  } finally {
    await file?.close();
  }
}

function addLine(timing: Timing, line: string): void {
  if (!line.trim()) return;
  try {
    const entry = JSON.parse(line) as unknown;
    if (typeof entry === "object" && entry !== null && typeof (entry as { type?: unknown }).type === "string") add(timing, entry as SessionEntry);
  } catch {
    // Skipped, as pi skips a line it cannot parse.
  }
}
