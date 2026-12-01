// A file as an HTTP answer, whole or as one byte range (media seeking, PDF
// viewers). The disk read follows the client: `Readable.toWeb` pauses it
// while the response's queue is full, so a slow client never makes a whole
// video pile up in memory.
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";

export type Range = { start: number; end: number } | "unsatisfiable" | undefined;

/** Parses one `bytes=` range against a file of `size` bytes; undefined means the whole file. */
export function parseRange(header: string | undefined, size: number): Range {
  if (!header) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return "unsatisfiable";
  let start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : size - 1;
  if (!match[1]) {
    start = Math.max(size - end, 0);
    end = size - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start || start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

/** Streams `path` (`size` bytes) with `headers`, honouring a Range header. */
export function fileResponse(path: string, size: number, rangeHeader: string | undefined, headers: Record<string, string>): Response {
  const base = { ...headers, "Accept-Ranges": "bytes" };
  const range = parseRange(rangeHeader, size);
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${size}` } });
  const body = (options?: { start: number; end: number }) => Readable.toWeb(createReadStream(path, options)) as ReadableStream<Uint8Array>;
  if (!range) return new Response(size === 0 ? null : body(), { headers: { ...base, "Content-Length": String(size) } });
  return new Response(body(range), {
    status: 206,
    headers: { ...base, "Content-Length": String(range.end - range.start + 1), "Content-Range": `bytes ${range.start}-${range.end}/${size}` },
  });
}
