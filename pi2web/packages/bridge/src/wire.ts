// The bridge channel between the extension inside pi and the Pi2Web server:
// JSON lines over a Unix socket. Both ends use this file; it has no
// dependencies, because pi loads the extension side as is.
//
// After connecting, the extension sends `hello` with its process's secret;
// the server answers `welcome` or closes. Then either side may send requests
// (`req`, answered by one `res` with the same id) and events (`evt`).
import type { Socket } from "node:net";

export const BRIDGE_PROTOCOL = 1;
/** Names the handoff file (socket and secret) in the environment pi starts with. */
export const BRIDGE_ENV = "P2W_BRIDGE";

export type Frame =
  | { t: "hello"; v: number; token: string; pid: number }
  | { t: "welcome"; v: number }
  | { t: "req"; id: number; method: string; params?: unknown }
  | { t: "res"; id: number; ok: true; result?: unknown }
  | { t: "res"; id: number; ok: false; error: string }
  | { t: "evt"; name: string; data?: unknown };

/** A request the other side could not serve; `message` is short and safe to show. */
export class BridgeError extends Error {}

const LF = 0x0a;

/**
 * Splits a socket's bytes into frames. A line over `maxLineBytes` (a function:
 * the limit can grow after the handshake), a line that
 * is not JSON, or one `parse` rejects ends the connection: the peer is broken
 * or hostile, and resyncing would only hide that.
 */
export function readFrames(socket: Socket, maxLineBytes: number | (() => number), parse: (value: unknown) => Frame | undefined, onFrame: (frame: Frame) => void): void {
  let parts: Buffer[] = [];
  let size = 0;
  socket.on("data", (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(LF); end !== -1; end = chunk.indexOf(LF, start)) {
      if (!append(chunk.subarray(start, end))) return;
      const line = Buffer.concat(parts, size).toString("utf8");
      parts = [];
      size = 0;
      start = end + 1;
      let frame: Frame | undefined;
      try {
        frame = parse(JSON.parse(line));
      } catch {
        frame = undefined;
      }
      if (!frame) return void socket.destroy();
      onFrame(frame);
      if (socket.destroyed) return;
    }
    append(chunk.subarray(start));
  });
  function append(bytes: Buffer): boolean {
    size += bytes.length;
    if (size > (typeof maxLineBytes === "number" ? maxLineBytes : maxLineBytes())) {
      parts = [];
      socket.destroy();
      return false;
    }
    if (bytes.length > 0) parts.push(bytes);
    return true;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const isName = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 64;

/** The extension's check of what the server sends (the server checks with Zod). */
export function parseServerFrame(value: unknown): Frame | undefined {
  if (!isRecord(value)) return undefined;
  if (value.t === "welcome" && value.v === BRIDGE_PROTOCOL) return { t: "welcome", v: BRIDGE_PROTOCOL };
  if (value.t === "req" && isId(value.id) && isName(value.method)) return { t: "req", id: value.id, method: value.method, params: value.params };
  if (value.t === "evt" && isName(value.name)) return { t: "evt", name: value.name, data: value.data };
  if (value.t === "res" && isId(value.id)) {
    if (value.ok === true) return { t: "res", id: value.id, ok: true, result: value.result };
    if (value.ok === false && typeof value.error === "string") return { t: "res", id: value.id, ok: false, error: value.error.slice(0, 500) };
  }
  return undefined;
}

export function writeFrame(socket: Socket, frame: Frame): void {
  if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(frame)}\n`);
}

export type RequestHandler = (params: unknown) => unknown;

export interface PeerOptions {
  /** Requests waiting for an answer at once; more are refused. */
  maxPending?: number;
  /** Requests answered at once (both ends ask the other side little and rarely). */
  defaultTimeoutMs?: number;
}

/**
 * Requests and events over one authenticated connection. Requests the other
 * side sends go to the handler registered for their method; an unknown
 * method or a failing handler is answered with a short error, never a stack.
 */
export class Peer {
  private readonly socket: Socket;
  private readonly handlers: ReadonlyMap<string, RequestHandler>;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private readonly eventListeners = new Set<(name: string, data: unknown) => void>();
  private readonly maxPending: number;
  private readonly defaultTimeoutMs: number;
  private nextId = 1;
  readonly closed: Promise<void>;

  constructor(socket: Socket, handlers: ReadonlyMap<string, RequestHandler>, options: PeerOptions = {}) {
    this.socket = socket;
    this.handlers = handlers;
    this.maxPending = options.maxPending ?? 64;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 10_000;
    // A reset by the other side is a close like any other, never an uncaught error.
    socket.on("error", () => socket.destroy());
    this.closed = new Promise((resolve) => socket.once("close", () => resolve()));
    void this.closed.then(() => {
      for (const [id, call] of this.pending) {
        clearTimeout(call.timer);
        call.reject(new BridgeError("The bridge connection closed."));
        this.pending.delete(id);
      }
    });
  }

  get open(): boolean {
    return !this.socket.destroyed;
  }

  /** Feeds one frame read from the socket (after the handshake). */
  receive(frame: Frame): void {
    if (frame.t === "res") {
      const call = this.pending.get(frame.id);
      if (!call) return;
      this.pending.delete(frame.id);
      clearTimeout(call.timer);
      if (frame.ok) call.resolve(frame.result);
      else call.reject(new BridgeError(frame.error));
    } else if (frame.t === "req") {
      void this.serve(frame.id, frame.method, frame.params);
    } else if (frame.t === "evt") {
      for (const listener of this.eventListeners) {
        try {
          listener(frame.name, frame.data);
        } catch {
          // A listener's failure is its own; the others still hear the event.
        }
      }
    } else {
      // A second handshake frame means the peer does not follow the protocol.
      this.socket.destroy();
    }
  }

  request(method: string, params?: unknown, timeoutMs = this.defaultTimeoutMs): Promise<unknown> {
    if (!this.open) return Promise.reject(new BridgeError("The bridge is not connected."));
    if (this.pending.size >= this.maxPending) return Promise.reject(new BridgeError("The bridge is busy."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError("The bridge did not answer in time."));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      writeFrame(this.socket, params === undefined ? { t: "req", id, method } : { t: "req", id, method, params });
    });
  }

  emit(name: string, data?: unknown): void {
    writeFrame(this.socket, data === undefined ? { t: "evt", name } : { t: "evt", name, data });
  }

  onEvent(listener: (name: string, data: unknown) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  close(): void {
    this.socket.destroy();
  }

  private async serve(id: number, method: string, params: unknown): Promise<void> {
    const handler = this.handlers.get(method);
    if (!handler) return writeFrame(this.socket, { t: "res", id, ok: false, error: `Unknown bridge method: ${method.slice(0, 64)}` });
    try {
      const result = await handler(params);
      writeFrame(this.socket, result === undefined ? { t: "res", id, ok: true } : { t: "res", id, ok: true, result });
    } catch (error) {
      writeFrame(this.socket, { t: "res", id, ok: false, error: error instanceof BridgeError ? error.message : "The bridge request failed." });
    }
  }
}
