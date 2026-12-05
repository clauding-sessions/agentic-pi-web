// One end of the bridge channel (protocol.ts) over a socket: framing,
// requests with ids and timeouts, events. Used by the extension inside pi and
// by the server, so both speak exactly the same protocol. Anything malformed
// closes the channel: neither side guesses at a broken peer.
import type { Socket } from "node:net";
import { MAX_FRAME_BYTES, type Frame, type RequestFrame, type ResponseFrame } from "./protocol.ts";

/** An error the handler wants the other side to see: a code and a short fixed text, never an internal message. */
export class BridgeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
  }
}

export type Handler = (params: unknown) => unknown;

export interface PeerOptions {
  maxFrameBytes?: number;
  requestTimeoutMs?: number;
  /** Requests this side may have open at once. */
  maxPending?: number;
  /** Requests from the other side handled at once; more are refused. */
  maxIncoming?: number;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

const LF = 0x0a;
/** Unread output beyond this means the other side stopped reading. */
const MAX_BUFFERED_BYTES = 16 * 1024 * 1024;

export class Peer {
  private readonly socket: Socket;
  private readonly maxFrameBytes: number;
  private readonly requestTimeoutMs: number;
  private readonly maxPending: number;
  private readonly maxIncoming: number;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Map<string, Handler>();
  private readonly eventListeners = new Set<(name: string, data: unknown) => void>();
  private readonly closeListeners = new Set<() => void>();
  private parts: Buffer[] = [];
  private size = 0;
  private nextId = 1;
  private incoming = 0;
  /** Before open(), frames wait here for expect() (the handshake). */
  private early: Frame[] = [];
  private waiter: ((frame: Frame) => void) | undefined;
  private isOpen = false;
  private isClosed = false;
  readonly closed: Promise<void>;

  constructor(socket: Socket, options: PeerOptions = {}) {
    this.socket = socket;
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.maxPending = options.maxPending ?? 64;
    this.maxIncoming = options.maxIncoming ?? 16;
    this.closed = new Promise((resolve) => this.closeListeners.add(resolve));
    socket.on("data", (chunk: Buffer) => this.receive(chunk));
    socket.on("error", () => this.close());
    socket.on("close", () => this.close());
  }

  get alive(): boolean {
    return !this.isClosed;
  }

  /** The next frame before open(); rejects after the timeout or when the channel closes. */
  expect(timeoutMs: number): Promise<Frame> {
    const early = this.early.shift();
    if (early) return Promise.resolve(early);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = undefined;
        reject(new BridgeError("timeout", "No answer in time."));
      }, timeoutMs);
      const offClose = this.onClose(() => {
        clearTimeout(timer);
        reject(new BridgeError("closed", "The channel closed."));
      });
      this.waiter = (frame) => {
        clearTimeout(timer);
        offClose();
        this.waiter = undefined;
        resolve(frame);
      };
    });
  }

  /** Ends the handshake: requests, responses and events flow from here on. */
  open(): void {
    this.isOpen = true;
    const early = this.early;
    this.early = [];
    for (const frame of early) this.dispatch(frame);
  }

  handle(method: string, handler: Handler): void {
    this.handlers.set(method, handler);
  }

  onEvent(listener: (name: string, data: unknown) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onClose(listener: () => void): () => void {
    if (this.isClosed) {
      listener();
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  request(method: string, params?: unknown, timeoutMs = this.requestTimeoutMs): Promise<unknown> {
    if (this.isClosed || !this.isOpen) return Promise.reject(new BridgeError("closed", "The bridge is not connected."));
    if (this.pending.size >= this.maxPending) return Promise.reject(new BridgeError("busy", "Too many bridge requests."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError("timeout", "The bridge did not answer in time."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send(params === undefined ? { t: "req", id, m: method } : { t: "req", id, m: method, p: params });
    });
  }

  /** False when the event could not be sent (not open, closed, too large). */
  notify(name: string, data?: unknown): boolean {
    return this.isOpen && this.send(data === undefined ? { t: "evt", n: name } : { t: "evt", n: name, d: data });
  }

  /** Writes one frame; false when it could not be sent (closed, too large). */
  send(frame: Frame): boolean {
    if (this.isClosed) return false;
    const line = `${JSON.stringify(frame)}\n`;
    if (Buffer.byteLength(line) > this.maxFrameBytes) return false;
    this.socket.write(line);
    if (this.socket.writableLength > MAX_BUFFERED_BYTES) this.close();
    return true;
  }

  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.socket.destroy();
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new BridgeError("closed", "The bridge disconnected."));
    }
    this.pending.clear();
    this.parts = [];
    for (const listener of this.closeListeners) listener();
    this.closeListeners.clear();
  }

  private receive(chunk: Buffer): void {
    let start = 0;
    for (let end = chunk.indexOf(LF); end !== -1 && !this.isClosed; end = chunk.indexOf(LF, start)) {
      if (!this.append(chunk.subarray(start, end))) return;
      const line = Buffer.concat(this.parts, this.size).toString("utf8");
      this.parts = [];
      this.size = 0;
      start = end + 1;
      this.line(line);
    }
    if (start < chunk.length && !this.isClosed) this.append(chunk.subarray(start));
  }

  private append(bytes: Buffer): boolean {
    this.size += bytes.length;
    if (this.size > this.maxFrameBytes) {
      this.close();
      return false;
    }
    if (bytes.length > 0) this.parts.push(bytes);
    return true;
  }

  private line(line: string): void {
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      this.close();
      return;
    }
    if (typeof frame !== "object" || frame === null || Array.isArray(frame) || typeof (frame as { t?: unknown }).t !== "string") {
      this.close();
      return;
    }
    if (this.isOpen) this.dispatch(frame as Frame);
    else if (this.waiter) this.waiter(frame as Frame);
    else if (this.early.length < 4) this.early.push(frame as Frame);
    else this.close();
  }

  private dispatch(frame: Frame): void {
    if (frame.t === "req" && Number.isSafeInteger(frame.id) && typeof frame.m === "string") void this.answer(frame);
    else if (frame.t === "res" && Number.isSafeInteger(frame.id)) this.settle(frame);
    else if (frame.t === "evt" && typeof frame.n === "string") for (const listener of this.eventListeners) listener(frame.n, frame.d);
    else this.close();
  }

  private settle(frame: ResponseFrame): void {
    const pending = this.pending.get(frame.id);
    if (!pending) return; // timed out already
    this.pending.delete(frame.id);
    clearTimeout(pending.timer);
    if (frame.ok === true) pending.resolve(frame.r);
    else {
      const code = typeof frame.e?.code === "string" ? frame.e.code.slice(0, 64) : "failed";
      const message = typeof frame.e?.message === "string" ? frame.e.message.slice(0, 500) : "The bridge request failed.";
      pending.reject(new BridgeError(code, message));
    }
  }

  private async answer(frame: RequestFrame): Promise<void> {
    const fail = (code: string, message: string) => this.send({ t: "res", id: frame.id, ok: false, e: { code, message } });
    const handler = this.handlers.get(frame.m);
    if (!handler) return void fail("unknown_method", "Unknown bridge request.");
    if (this.incoming >= this.maxIncoming) return void fail("busy", "Too many bridge requests.");
    this.incoming++;
    try {
      const result = await handler(frame.p);
      if (!this.send(result === undefined ? { t: "res", id: frame.id, ok: true } : { t: "res", id: frame.id, ok: true, r: result })) fail("too_large", "The answer is too large.");
    } catch (error) {
      if (error instanceof BridgeError) fail(error.code, error.message);
      else fail("failed", "The bridge request failed.");
    } finally {
      this.incoming--;
    }
  }
}
