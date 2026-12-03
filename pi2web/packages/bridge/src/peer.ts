// One end of the bridge channel: strict JSONL framing (LF only, like pi's
// RPC) and request/response correlation over a socket. Both ends use it; each
// decides which frames it accepts through `parse`. Anything malformed or
// oversized ends the connection: the other side is a single known peer, so a
// protocol error means it is broken or not who it claims to be.
import type { Socket } from "node:net";
import { MAX_ERROR_LENGTH, MAX_FRAME_BYTES, type Frame } from "./protocol.ts";

const LF = 0x0a;

export type RequestHandler = (params: unknown) => unknown;

export interface PeerOptions {
  /** Turns a parsed JSON value into a frame this end accepts, or undefined to reject it. */
  parse: (value: unknown) => Frame | undefined;
  /** Largest incoming frame; can be raised later (setMaxFrameBytes). */
  maxFrameBytes?: number;
  /** Most requests this end may have open at once. */
  maxPending?: number;
  /** Prefix of this end's request ids, so the two ends never collide in logs. */
  idPrefix: string;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | undefined;
}

export class BridgeError extends Error {
  override name = "BridgeError";
}

export class Peer {
  /** Frames other than request and response (hello, welcome, event). */
  onFrame: (frame: Frame) => void = () => {};
  /** Called once when the connection ends; `reason` is set for a protocol error. */
  onClose: (reason: string | undefined) => void = () => {};
  parse: (value: unknown) => Frame | undefined;

  private readonly socket: Socket;
  private readonly handlers = new Map<string, RequestHandler>();
  private readonly pending = new Map<string, Pending>();
  private readonly maxPending: number;
  private readonly idPrefix: string;
  private maxFrameBytes: number;
  private parts: Buffer[] = [];
  private size = 0;
  private nextId = 1;
  private answering = 0;
  private closed = false;

  constructor(socket: Socket, options: PeerOptions) {
    this.socket = socket;
    this.parse = options.parse;
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
    this.maxPending = options.maxPending ?? 64;
    this.idPrefix = options.idPrefix;
    socket.on("data", (chunk: Buffer) => this.push(chunk));
    socket.on("error", () => this.close());
    socket.on("close", () => this.close());
  }

  get isClosed(): boolean {
    return this.closed;
  }

  setMaxFrameBytes(bytes: number): void {
    this.maxFrameBytes = bytes;
  }

  handle(method: string, handler: RequestHandler): void {
    this.handlers.set(method, handler);
  }

  send(frame: Frame): void {
    if (this.closed) return;
    // JSON.stringify escapes LF inside strings: the only LF is the terminator.
    const line = `${JSON.stringify(frame)}\n`;
    if (Buffer.byteLength(line) > MAX_FRAME_BYTES) {
      if (frame.type === "response") this.send({ type: "response", id: frame.id, error: "The answer is too large." });
      return;
    }
    this.socket.write(line);
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.closed) return Promise.reject(new BridgeError("The bridge is not connected."));
    if (this.pending.size >= this.maxPending) return Promise.reject(new BridgeError("Too many bridge requests."));
    const id = `${this.idPrefix}${this.nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => this.settle(id, new BridgeError(`The bridge did not answer ${method} in time.`)), timeoutMs) : undefined;
      timer?.unref();
      this.pending.set(id, { resolve, reject, timer });
      this.send({ type: "request", id, method, params });
    });
  }

  close(reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.parts = [];
    for (const id of [...this.pending.keys()]) this.settle(id, new BridgeError("The bridge connection closed."));
    this.socket.destroy();
    this.onClose(reason);
  }

  private push(chunk: Buffer): void {
    let start = 0;
    for (let end = chunk.indexOf(LF); end !== -1 && !this.closed; end = chunk.indexOf(LF, start)) {
      if (!this.append(chunk.subarray(start, end))) return;
      const line = Buffer.concat(this.parts, this.size).toString("utf8");
      this.parts = [];
      this.size = 0;
      start = end + 1;
      this.receive(line);
    }
    if (!this.closed && start < chunk.length) this.append(chunk.subarray(start));
  }

  private append(bytes: Buffer): boolean {
    this.size += bytes.length;
    if (this.size > this.maxFrameBytes) {
      this.close("frame too large");
      return false;
    }
    if (bytes.length > 0) this.parts.push(bytes);
    return true;
  }

  private receive(line: string): void {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      this.close("invalid JSON");
      return;
    }
    const frame = this.parse(value);
    if (!frame) {
      this.close("unexpected frame");
      return;
    }
    if (frame.type === "response") this.settle(frame.id, frame.error === undefined ? undefined : new BridgeError(frame.error), frame.result);
    else if (frame.type === "request") void this.answer(frame.id, frame.method, frame.params);
    else this.onFrame(frame);
  }

  private async answer(id: string, method: string, params: unknown): Promise<void> {
    const handler = this.handlers.get(method);
    if (!handler) {
      this.send({ type: "response", id, error: `Unknown method: ${method.slice(0, 64)}` });
      return;
    }
    // The other side gets as many requests answered at once as it may send.
    if (this.answering >= this.maxPending) {
      this.send({ type: "response", id, error: "Too many bridge requests." });
      return;
    }
    this.answering++;
    try {
      this.send({ type: "response", id, result: await handler(params) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The request failed.";
      this.send({ type: "response", id, error: message.slice(0, MAX_ERROR_LENGTH) });
    } finally {
      this.answering--;
    }
  }

  private settle(id: string, error: Error | undefined, result?: unknown): void {
    const pending = this.pending.get(id);
    // An answer to nothing we asked (or asked and gave up on) is ignored.
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (error) pending.reject(error);
    else pending.resolve(result);
  }
}
