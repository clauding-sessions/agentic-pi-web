// Framing on a TLS stream: a 4-byte big-endian length, then that many bytes
// of UTF-8 JSON. The decoder refuses a length over its limit before it
// buffers anything, so a peer cannot make it hold more than one frame's
// limit. A broken frame is not skipped: the connection closes (FrameError).

export class FrameError extends Error {
  readonly code: "too_large" | "empty" | "utf8";
  constructor(code: "too_large" | "empty" | "utf8", message: string) {
    super(message);
    this.name = "FrameError";
    this.code = code;
  }
}

const HEADER = 4;
/** The largest length the header can carry; limits stay far below it. */
const MAX_HEADER_VALUE = 0xffff_ffff;

export function encodeFrame(message: unknown, maxBytes: number): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  if (body.length > maxBytes || body.length > MAX_HEADER_VALUE) {
    throw new FrameError("too_large", `Frame of ${body.length} bytes is over the limit of ${maxBytes}.`);
  }
  const frame = Buffer.allocUnsafe(HEADER + body.length);
  frame.writeUInt32BE(body.length, 0);
  body.copy(frame, HEADER);
  return frame;
}

export class FrameDecoder {
  private parts: Buffer[] = [];
  private buffered = 0;
  private expected: number | null = null;
  private readonly utf8 = new TextDecoder("utf-8", { fatal: true });
  /** The limit can rise after the handshake (handshake → channel limit). */
  maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  /** The complete frames in this chunk, as text; throws FrameError on a broken frame. */
  push(chunk: Buffer): string[] {
    const frames: string[] = [];
    this.parts.push(chunk);
    this.buffered += chunk.length;
    for (;;) {
      if (this.expected === null) {
        if (this.buffered < HEADER) break;
        const length = this.take(HEADER).readUInt32BE(0);
        if (length === 0) throw new FrameError("empty", "Empty frame.");
        if (length > this.maxBytes) throw new FrameError("too_large", `Frame of ${length} bytes is over the limit of ${this.maxBytes}.`);
        this.expected = length;
      }
      if (this.buffered < this.expected) break;
      const body = this.take(this.expected);
      this.expected = null;
      try {
        frames.push(this.utf8.decode(body));
      } catch {
        throw new FrameError("utf8", "Frame is not valid UTF-8.");
      }
    }
    return frames;
  }

  /** Bytes of an unfinished frame; a peer that closes cleanly leaves none. */
  get pendingBytes(): number {
    return this.buffered + (this.expected === null ? 0 : HEADER);
  }

  private take(count: number): Buffer {
    const [only] = this.parts;
    const all = this.parts.length === 1 && only ? only : Buffer.concat(this.parts, this.buffered);
    const head = all.subarray(0, count);
    const rest = all.subarray(count);
    this.parts = rest.length > 0 ? [rest] : [];
    this.buffered = rest.length;
    return head;
  }
}
