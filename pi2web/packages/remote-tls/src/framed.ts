// Frames on a TLS socket, read one at a time with a deadline. Both listeners
// and the runner's client use it for the short exchanges of pairing and the
// handshake; a broken or oversized frame destroys the socket (FrameError).
import type { TLSSocket } from "node:tls";
import { FrameDecoder, FrameError, encodeFrame } from "@pi2web/remote-protocol";

export class FramedSocket {
  readonly socket: TLSSocket;
  private readonly decoder: FrameDecoder;
  private readonly queue: string[] = [];
  private waiting: ((frame: string | null) => void) | undefined;
  private listener: ((frame: string | null) => void) | undefined;
  private closed = false;
  private ended = false;

  constructor(socket: TLSSocket, maxFrameBytes: number) {
    this.socket = socket;
    this.decoder = new FrameDecoder(maxFrameBytes);
    socket.on("data", (chunk: Buffer) => {
      let frames: string[];
      try {
        frames = this.decoder.push(chunk);
      } catch (error) {
        if (!(error instanceof FrameError)) throw error;
        socket.destroy();
        return;
      }
      for (const frame of frames) this.deliver(frame);
    });
    const end = () => {
      this.closed = true;
      this.deliver(null);
    };
    socket.on("close", end);
    socket.on("end", end);
    socket.on("error", () => undefined);
  }

  get maxFrameBytes(): number {
    return this.decoder.maxBytes;
  }

  set maxFrameBytes(value: number) {
    this.decoder.maxBytes = value;
  }

  private deliver(frame: string | null): void {
    if (this.listener) {
      if (frame !== null || !this.ended) this.listener(frame);
      if (frame === null) this.ended = true;
      return;
    }
    const waiting = this.waiting;
    this.waiting = undefined;
    if (waiting) waiting(frame);
    else if (frame !== null) this.queue.push(frame);
  }

  /** The next frame's text, or null when the socket closed or the deadline passed (the socket is then destroyed). */
  next(timeoutMs: number): Promise<string | null> {
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.closed || this.socket.destroyed) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting = undefined;
        this.socket.destroy();
        resolve(null);
      }, timeoutMs);
      this.waiting = (frame) => {
        clearTimeout(timer);
        resolve(frame);
      };
    });
  }

  /**
   * From now on every frame goes to `listener` as it arrives (queued ones
   * first), and null once when the socket closes. For a channel's life after
   * its handshake; `next()` is not used any more.
   */
  stream(listener: (frame: string | null) => void): void {
    this.listener = listener;
    for (let frame = this.queue.shift(); frame !== undefined; frame = this.queue.shift()) listener(frame);
    if (this.closed || this.socket.destroyed) this.deliver(null);
  }

  send(message: unknown): void {
    if (!this.socket.destroyed) this.socket.write(encodeFrame(message, this.decoder.maxBytes));
  }

  /** Sends a last message, then closes the socket once it is written. */
  finish(message: unknown): void {
    if (this.socket.destroyed) return;
    this.socket.end(encodeFrame(message, this.decoder.maxBytes));
  }
}
