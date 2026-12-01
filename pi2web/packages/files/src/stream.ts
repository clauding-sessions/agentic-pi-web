// Serving a file's bytes: opened once, checked through what was opened, and
// streamed with backpressure, so a slow client never makes a whole video pile
// up in memory. Byte ranges for media seeking.
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import type { Stats } from "node:fs";

export interface OpenedFile {
  handle: FileHandle;
  stat: Stats;
}

/**
 * Opens a regular file for reading. `O_NOFOLLOW`: the caller passes the real
 * path it authorized, so a link put there since is refused, not followed.
 * `O_NONBLOCK`: a FIFO opens without waiting for a writer, and is then refused.
 * Undefined when there is no regular file to read.
 */
export async function openRegularFile(realPath: string): Promise<OpenedFile | undefined> {
  let handle: FileHandle;
  try {
    handle = await open(realPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  const stat = await handle.stat();
  if (stat.isFile()) return { handle, stat };
  await handle.close();
  return undefined;
}

export type ByteRange = { start: number; end: number };

/** `Range: bytes=a-b`, `a-` or `-n` against `size`; "invalid" for anything unsatisfiable. */
export function parseByteRange(header: string | undefined, size: number): ByteRange | "invalid" | undefined {
  if (!header) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return "invalid";
  let start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : size - 1;
  if (!match[1] && match[2]) {
    start = Math.max(size - Number(match[2]), 0);
    end = size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start || start >= size) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}

/** The file's bytes (or a range) as a web stream; the handle closes when it ends or is cancelled. */
export function fileBodyStream(file: OpenedFile, range?: ByteRange): ReadableStream<Uint8Array> {
  const stream = file.handle.createReadStream({ autoClose: true, ...(range ?? {}) });
  return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
}
