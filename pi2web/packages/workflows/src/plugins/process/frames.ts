// Messages between the server and the plugin process (T9.5/3, W4): each one
// v8-serialized (Buffers, Dates and Maps survive), framed on the pipe with
// its length. The relay workers pass the bytes through; only the two main
// threads serialize and read them.
import { deserialize, serialize } from "node:v8";

/** A frame larger than this ends the connection: no message of the plugin protocol comes near it. */
export const MAX_FRAME_BYTES = 512 * 1024 * 1024;

export type WireError = { name: string; message: string; workflowError?: true; code?: string; description?: string; itemIndex?: number; httpCode?: number; details?: unknown; stack?: string };

export type Message =
  | { kind: "request"; id: number; method: string; params: unknown }
  | { kind: "response"; id: number; ok: true; value: unknown }
  | { kind: "response"; id: number; ok: false; error: WireError }
  | { kind: "notify"; method: string; params: unknown };

export const encode = (message: Message): Uint8Array => serialize(message);

export function decode(bytes: Uint8Array): Message | undefined {
  try {
    const value: unknown = deserialize(bytes);
    const kind = (value as { kind?: unknown } | null)?.kind;
    return kind === "request" || kind === "response" || kind === "notify" ? (value as Message) : undefined;
  } catch {
    return undefined;
  }
}

/** One frame on the pipe: the length, then the bytes. */
export function frame(bytes: Uint8Array): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(bytes.byteLength);
  return Buffer.concat([head, bytes]);
}

/** Cuts the pipe's chunks into frames; throws on a frame over the limit. */
export class FrameReader {
  #pending: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Uint8Array[] {
    this.#pending = this.#pending.length ? Buffer.concat([this.#pending, chunk]) : chunk;
    const frames: Uint8Array[] = [];
    while (this.#pending.length >= 4) {
      const size = this.#pending.readUInt32BE(0);
      if (size > MAX_FRAME_BYTES) throw new Error("plugin process frame too large");
      if (this.#pending.length < 4 + size) break;
      frames.push(Uint8Array.prototype.slice.call(this.#pending, 4, 4 + size));
      this.#pending = this.#pending.subarray(4 + size);
    }
    return frames;
  }
}
