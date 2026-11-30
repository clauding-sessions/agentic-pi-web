// Strict JSONL framing as pi's docs/rpc.md requires: records end at LF only.
// Node's readline would also split on U+2028/U+2029, which are valid inside
// JSON strings, so this splits raw bytes instead.

const LF = 0x0a;

export class JsonlDecoder {
  private parts: Buffer[] = [];
  private size = 0;
  private overflowed = false;
  private readonly onLine: (line: string) => void;
  private readonly onOverflow: (bytes: number) => void;
  private readonly maxLineBytes: number;

  constructor(options: {
    onLine: (line: string) => void;
    onOverflow: (bytes: number) => void;
    maxLineBytes: number;
  }) {
    this.onLine = options.onLine;
    this.onOverflow = options.onOverflow;
    this.maxLineBytes = options.maxLineBytes;
  }

  push(chunk: Buffer): void {
    let start = 0;
    for (let end = chunk.indexOf(LF); end !== -1; end = chunk.indexOf(LF, start)) {
      this.append(chunk.subarray(start, end));
      this.flushLine();
      start = end + 1;
    }
    if (start < chunk.length) this.append(chunk.subarray(start));
  }

  /** Bytes left after the last LF, which a well-behaved writer never leaves. */
  get pendingBytes(): number {
    return this.size;
  }

  private append(bytes: Buffer): void {
    if (bytes.length === 0) return;
    this.size += bytes.length;
    // A record over the limit is dropped up to its LF instead of buffered, so
    // one runaway record cannot exhaust memory; the stream resyncs after it.
    if (this.overflowed || this.size > this.maxLineBytes) {
      this.overflowed = true;
      this.parts = [];
      return;
    }
    this.parts.push(bytes);
  }

  private flushLine(): void {
    const size = this.size;
    const parts = this.parts;
    const overflowed = this.overflowed;
    this.parts = [];
    this.size = 0;
    this.overflowed = false;
    if (overflowed) {
      this.onOverflow(size);
      return;
    }
    let line = Buffer.concat(parts, size).toString("utf8");
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line.length > 0) this.onLine(line);
  }
}

export function encodeRecord(record: unknown): string {
  // JSON.stringify escapes LF inside strings, so the only LF is the terminator.
  return `${JSON.stringify(record)}\n`;
}
