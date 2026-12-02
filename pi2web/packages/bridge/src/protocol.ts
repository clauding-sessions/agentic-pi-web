// The bridge channel (T7.1, PLAN §8 E29): the bridge extension inside a pi
// process and the Pi2Web server talk over a Unix socket, one JSON record per
// line (LF only, as pi's RPC). Protocol 1:
//   bridge → server  {"type":"hello","protocol":1,"token":"…"}   first record
//   server → bridge  {"type":"welcome","protocol":1}             or "refused"
//   both ways        {"type":"request","id":1,"method":"ping","params":…}
//                    {"type":"response","id":1,"result":…} | {"type":"response","id":1,"error":"…"}
//   bridge → server  {"type":"event","name":"session_start","data":…}
// Each side treats the other's records as untrusted input: shapes are
// checked, records and open requests are capped, and a protocol error closes
// the channel. This file runs in pi too, so it imports nothing but Node and
// the dependency-free JSONL decoder.
import type { Socket } from "node:net";
import { JsonlDecoder, encodeRecord } from "@pi2web/pi-rpc/jsonl";

export const PROTOCOL_VERSION = 1;
/** How Pi2Web hands the socket and the process's secret to the bridge; the bridge removes both from pi's environment. */
export const SOCKET_ENV = "P2W_BRIDGE_SOCKET";
export const TOKEN_ENV = "P2W_BRIDGE_TOKEN";
export const MAX_RECORD_BYTES = 4 * 1024 * 1024;
export const HELLO_TIMEOUT_MS = 5_000;
export const REQUEST_TIMEOUT_MS = 10_000;
/** Open requests per direction; more is a misbehaving peer. */
const MAX_PENDING = 64;
/** Unread output toward a peer that stopped reading. */
const MAX_WRITE_BACKLOG = 16 * 1024 * 1024;

const NAME = /^[a-z][a-z0-9_]{0,63}$/;

export type Frame =
  | { type: "hello"; protocol: number; token: string }
  | { type: "welcome"; protocol: number }
  | { type: "refused"; reason: string }
  | { type: "request"; id: number; method: string; params?: unknown }
  | { type: "response"; id: number; result?: unknown; error?: string }
  | { type: "event"; name: string; data?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const shortText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

/** One record, checked; undefined for anything that is not a frame of this protocol. */
export function parseFrame(line: string): Frame | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  switch (value.type) {
    case "hello":
      return isId(value.protocol) && shortText(value.token, 256) ? { type: "hello", protocol: value.protocol, token: value.token } : undefined;
    case "welcome":
      return isId(value.protocol) ? { type: "welcome", protocol: value.protocol } : undefined;
    case "refused":
      return shortText(value.reason, 200) ? { type: "refused", reason: value.reason } : undefined;
    case "request":
      return isId(value.id) && typeof value.method === "string" && NAME.test(value.method) ? { type: "request", id: value.id, method: value.method, params: value.params } : undefined;
    case "response":
      if (!isId(value.id)) return undefined;
      if (value.error === undefined) return { type: "response", id: value.id, result: value.result };
      return shortText(value.error, 1_000) ? { type: "response", id: value.id, error: value.error } : undefined;
    case "event":
      return typeof value.name === "string" && NAME.test(value.name) ? { type: "event", name: value.name, data: value.data } : undefined;
    default:
      return undefined;
  }
}

/** A failure the other side reported, or the channel's own; its message is short and safe to log. */
export class BridgeError extends Error {
  override name = "BridgeError";
}

export type RequestHandler = (params: unknown) => unknown;
export type EventListener = (name: string, data: unknown) => void;

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

/**
 * One end of the channel over a connected socket. Before `establish()` it
 * accepts exactly one record, the handshake (`firstFrame`); afterwards it
 * answers requests with its handlers, settles its own requests, and passes
 * events on. Any record out of place closes it.
 */
export class Channel {
  private readonly socket: Socket;
  private readonly decoder: JsonlDecoder;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Map<string, RequestHandler>();
  private readonly listeners = new Set<EventListener>();
  private handshake: { frame?: Frame; waiter?: (frame: Frame) => void } = {};
  private established = false;
  private incoming = 0;
  private nextId = 1;
  private isClosed = false;
  /** Settles once the socket is gone, for whatever reason. */
  readonly closed: Promise<void>;

  constructor(socket: Socket) {
    this.socket = socket;
    this.decoder = new JsonlDecoder({ maxLineBytes: MAX_RECORD_BYTES, onLine: (line) => this.receive(line), onOverflow: () => this.close() });
    let done: () => void = () => {};
    this.closed = new Promise((resolve) => (done = resolve));
    socket.on("data", (chunk: Buffer) => this.decoder.push(chunk));
    socket.on("error", () => this.close());
    socket.on("close", () => {
      this.close();
      done();
    });
  }

  get isOpen(): boolean {
    return !this.isClosed;
  }

  /** The handshake record; rejects when none arrives in time or the socket closes. */
  firstFrame(timeoutMs = HELLO_TIMEOUT_MS): Promise<Frame> {
    if (this.handshake.frame) return Promise.resolve(this.handshake.frame);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close();
        reject(new BridgeError("no handshake in time"));
      }, timeoutMs).unref();
      void this.closed.then(() => {
        clearTimeout(timer);
        reject(new BridgeError("closed during the handshake"));
      });
      this.handshake.waiter = (frame) => {
        clearTimeout(timer);
        resolve(frame);
      };
    });
  }

  /** Handshake done: from now on requests, responses and events flow. */
  establish(): void {
    this.established = true;
  }

  handle(method: string, handler: RequestHandler): void {
    this.handlers.set(method, handler);
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Sends a handshake or event record; false when the channel is closed or the record too large. */
  send(frame: Frame): boolean {
    if (this.isClosed) return false;
    const record = encodeRecord(frame);
    if (Buffer.byteLength(record) > MAX_RECORD_BYTES) return false;
    if (this.socket.writableLength > MAX_WRITE_BACKLOG) {
      this.close();
      return false;
    }
    this.socket.write(record);
    return true;
  }

  request(method: string, params?: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
    if (!this.established || this.isClosed) return Promise.reject(new BridgeError("bridge not connected"));
    if (this.pending.size >= MAX_PENDING) return Promise.reject(new BridgeError("too many open requests"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError(`${method} did not answer in time`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      if (!this.send({ type: "request", id, method, ...(params === undefined ? {} : { params }) })) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new BridgeError(`${method} could not be sent`));
      }
    });
  }

  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new BridgeError("bridge closed"));
    }
    this.pending.clear();
    this.socket.destroy();
  }

  private receive(line: string): void {
    const frame = parseFrame(line);
    if (!frame) return this.close();
    if (!this.established) {
      // Exactly one record before the handshake is done.
      if (this.handshake.frame) return this.close();
      this.handshake.frame = frame;
      this.handshake.waiter?.(frame);
      return;
    }
    if (frame.type === "request") return void this.answer(frame);
    if (frame.type === "response") return this.settle(frame);
    if (frame.type === "event") {
      for (const listener of this.listeners) {
        try {
          listener(frame.name, frame.data);
        } catch {
          // One listener's failure is not the channel's.
        }
      }
      return;
    }
    this.close();
  }

  private settle(frame: Extract<Frame, { type: "response" }>): void {
    const pending = this.pending.get(frame.id);
    if (!pending) return;
    this.pending.delete(frame.id);
    clearTimeout(pending.timer);
    if (frame.error !== undefined) pending.reject(new BridgeError(frame.error));
    else pending.resolve(frame.result);
  }

  private async answer(frame: Extract<Frame, { type: "request" }>): Promise<void> {
    const handler = this.handlers.get(frame.method);
    if (!handler) return void this.send({ type: "response", id: frame.id, error: `unknown method ${frame.method}` });
    if (this.incoming >= MAX_PENDING) return void this.send({ type: "response", id: frame.id, error: "busy" });
    this.incoming++;
    try {
      const result = await handler(frame.params);
      if (!this.send({ type: "response", id: frame.id, result })) this.send({ type: "response", id: frame.id, error: "answer too large" });
    } catch (error) {
      // Only a BridgeError's text is meant for the other side.
      this.send({ type: "response", id: frame.id, error: error instanceof BridgeError ? error.message.slice(0, 1_000) : `${frame.method} failed` });
    } finally {
      this.incoming--;
    }
  }
}
