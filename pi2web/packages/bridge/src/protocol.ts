// The bridge channel's wire format, shared by the extension (inside pi) and
// the server. One JSON object per line over a Unix socket. The bridge speaks
// first with `hello`; after the server's `welcome` either side may `call` the
// other (answered by `result` or `error` with the same id) or `notify` it.
//
// No dependencies: pi loads this file into its own process with the extension.

export const PROTOCOL_VERSION = 1;

/** Set by the server for one pi process; the extension reads and removes them at load. */
export const ENV_SOCKET = "P2W_BRIDGE_SOCKET";
export const ENV_CHANNEL = "P2W_BRIDGE_CHANNEL";
export const ENV_TOKEN = "P2W_BRIDGE_TOKEN";

/** Largest frame either side accepts; a longer line closes the connection. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
/** Largest frame before `welcome`: a hello is far smaller. */
export const MAX_HELLO_BYTES = 1024;

export type Frame =
  | { type: "hello"; version: number; channel: string; token: string }
  | { type: "welcome"; version: number }
  | { type: "call"; id: number; method: string; params?: unknown }
  | { type: "result"; id: number; result?: unknown }
  | { type: "error"; id: number; message: string }
  | { type: "notify"; method: string; params?: unknown };

/** Splits a byte stream into lines; reports a line longer than `maxBytes` instead of buffering it. */
export class LineReader {
  private chunks: Buffer[] = [];
  private size = 0;
  maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  /** The complete lines in `chunk`, or `undefined` when a line is too long (the caller closes). */
  push(chunk: Buffer): string[] | undefined {
    const lines: string[] = [];
    let start = 0;
    for (let nl = chunk.indexOf(10); nl !== -1; nl = chunk.indexOf(10, start)) {
      const part = chunk.subarray(start, nl);
      if (this.size + part.length > this.maxBytes) return undefined;
      lines.push(Buffer.concat([...this.chunks, part]).toString("utf8"));
      this.chunks = [];
      this.size = 0;
      start = nl + 1;
    }
    const rest = chunk.subarray(start);
    if (this.size + rest.length > this.maxBytes) return undefined;
    if (rest.length > 0) {
      this.chunks.push(rest);
      this.size += rest.length;
    }
    return lines;
  }
}

export function encodeFrame(frame: Frame): string {
  return `${JSON.stringify(frame)}\n`;
}
