// A file as a response body: byte ranges for media, and read from disk only as
// fast as the client takes it, so a slow client never makes a whole video
// pile up in memory.
import type { FileHandle } from "node:fs/promises";

export type ByteRange = { start: number; end: number };

/**
 * A `Range: bytes=…` header against a file of `size` bytes: undefined without
 * one, "invalid" for anything unsatisfiable (416), else the inclusive range.
 * Only single ranges; a multi-range request is answered invalid.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | "invalid" | undefined {
  if (!header) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return "invalid";
  let start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : size - 1;
  if (!match[1] && match[2]) {
    start = Math.max(size - Number(match[2]), 0);
    end = size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}

/** The handle's bytes (closed when the stream ends or is cancelled). */
export function fileBodyStream(handle: FileHandle, range?: ByteRange): ReadableStream<Uint8Array> {
  const source = handle.createReadStream(range ? { start: range.start, end: range.end, autoClose: true } : { autoClose: true });
  let closed = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      source.on("data", (chunk) => {
        if (closed || typeof chunk === "string") return;
        try {
          controller.enqueue(new Uint8Array(chunk));
          if ((controller.desiredSize ?? 1) <= 0) source.pause();
        } catch {
          closed = true;
          source.destroy();
        }
      });
      source.once("end", () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // The browser may cancel a media probe before the file ends.
        }
      });
      source.once("error", (error) => {
        if (closed) return;
        closed = true;
        try {
          controller.error(error);
        } catch {
          // The client already went.
        }
      });
    },
    pull() {
      if (!closed) source.resume();
    },
    cancel() {
      closed = true;
      source.destroy();
    },
  });
}
