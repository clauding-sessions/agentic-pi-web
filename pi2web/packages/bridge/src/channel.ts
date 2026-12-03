// Both ends of the bridge channel use this file: the server and the bridge
// extension inside pi. Records are JSON, one per LF-terminated line (split on
// bytes, as pi's RPC framing: U+2028 inside a string is no line break). A
// record over the limit or one that is not JSON ends the connection: either
// side is broken or hostile, and resyncing would only hide it.
import type { Socket } from "node:net";
import type { Event, Message, Request, Response } from "./protocol.ts";

const LF = 0x0a;
const MAX_ID_LENGTH = 64;
const MAX_METHOD_LENGTH = 64;
const MAX_ERROR_LENGTH = 300;
/** Requests from the other side that may run at once; more are refused, not queued. */
const MAX_INCOMING = 64;

export class ChannelError extends Error {}

/** LF-delimited JSON records over a socket. */
export class RecordSocket {
  /** Raised after the handshake (a hello is small, a system prompt is not). */
  maxRecordBytes: number;
  private readonly socket: Socket;
  private readonly listeners = new Set<(record: unknown) => void>();
  private parts: Buffer[] = [];
  private size = 0;
  private ended = false;
  readonly closed: Promise<void>;

  constructor(socket: Socket, maxRecordBytes: number) {
    this.socket = socket;
    this.maxRecordBytes = maxRecordBytes;
    this.closed = new Promise((resolve) => socket.once("close", () => resolve()));
    socket.on("data", (chunk: Buffer) => this.push(chunk));
    // A reset peer is an ordinary end; "close" follows.
    socket.on("error", () => {});
    void this.closed.then(() => {
      this.ended = true;
      this.listeners.clear();
    });
  }

  get open(): boolean {
    return !this.ended && !this.socket.destroyed;
  }

  onRecord(listener: (record: unknown) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(record: unknown): void {
    if (!this.open) return;
    // JSON.stringify escapes LF inside strings: the only LF is the terminator.
    this.socket.write(`${JSON.stringify(record)}\n`);
  }

  close(): void {
    this.ended = true;
    this.socket.destroy();
  }

  private push(chunk: Buffer): void {
    let start = 0;
    for (let end = chunk.indexOf(LF); end !== -1 && !this.ended; end = chunk.indexOf(LF, start)) {
      if (!this.append(chunk.subarray(start, end))) return;
      this.flush();
      start = end + 1;
    }
    if (start < chunk.length && !this.ended) this.append(chunk.subarray(start));
  }

  private append(bytes: Buffer): boolean {
    this.size += bytes.length;
    if (this.size > this.maxRecordBytes) {
      this.close();
      return false;
    }
    if (bytes.length > 0) this.parts.push(bytes);
    return true;
  }

  private flush(): void {
    const text = Buffer.concat(this.parts, this.size).toString("utf8");
    this.parts = [];
    this.size = 0;
    if (text.trim() === "") return;
    let record: unknown;
    try {
      record = JSON.parse(text);
    } catch {
      this.close();
      return;
    }
    // A snapshot: a listener added now (the Peer after a handshake) must not see this record.
    for (const listener of [...this.listeners]) listener(record);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isName = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max;

/** The envelope of a record after the handshake; undefined when it is none of the three kinds. */
export function parseMessage(value: unknown): Message | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === "request") {
    if (!isName(value.id, MAX_ID_LENGTH) || !isName(value.method, MAX_METHOD_LENGTH)) return undefined;
    return { type: "request", id: value.id, method: value.method, params: value.params };
  }
  if (value.type === "response") {
    if (!isName(value.id, MAX_ID_LENGTH)) return undefined;
    if (value.ok === true) return { type: "response", id: value.id, ok: true, result: value.result };
    if (value.ok === false && typeof value.error === "string") {
      return { type: "response", id: value.id, ok: false, error: value.error.slice(0, MAX_ERROR_LENGTH) };
    }
    return undefined;
  }
  if (value.type === "event" && isName(value.name, MAX_METHOD_LENGTH)) return { type: "event", name: value.name, data: value.data };
  return undefined;
}

/** A short message for the other side: never a stack, never more than a line. */
export function shortError(error: unknown): string {
  const message = error instanceof Error ? error.message : "failed";
  return (message.split("\n")[0] ?? "failed").slice(0, MAX_ERROR_LENGTH) || "failed";
}

export type Handler = (params: unknown) => unknown;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** Requests, responses and events over a record socket whose handshake is done. */
export class Peer {
  readonly records: RecordSocket;
  private readonly idPrefix: string;
  private readonly handlers = new Map<string, Handler>();
  private readonly eventListeners = new Set<(event: Event) => void>();
  private readonly pending = new Map<string, Pending>();
  private nextId = 1;
  private incoming = 0;

  /** `idPrefix` keeps the two sides' request ids apart in logs. */
  constructor(records: RecordSocket, idPrefix: string) {
    this.records = records;
    this.idPrefix = idPrefix;
    records.onRecord((record) => this.receive(record));
    void records.closed.then(() => {
      for (const [id, pending] of this.pending) {
        clearTimeout(pending.timer);
        pending.reject(new ChannelError("The bridge connection closed."));
        this.pending.delete(id);
      }
    });
  }

  get open(): boolean {
    return this.records.open;
  }

  /** Answers the other side's requests for `method`; what the handler throws goes back as a short error. */
  handle(method: string, handler: Handler): void {
    this.handlers.set(method, handler);
  }

  onEvent(listener: (event: Event) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  emit(name: string, data?: unknown): void {
    this.records.send({ type: "event", name, data } satisfies Event);
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (!this.open) return Promise.reject(new ChannelError("The bridge is not connected."));
    const id = `${this.idPrefix}${this.nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ChannelError(`The bridge did not answer ${method} in time.`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      this.records.send({ type: "request", id, method, params } satisfies Request);
    });
  }

  close(): void {
    this.records.close();
  }

  private receive(record: unknown): void {
    const message = parseMessage(record);
    if (!message) {
      this.close();
      return;
    }
    if (message.type === "response") this.settle(message);
    else if (message.type === "request") void this.answer(message);
    else for (const listener of this.eventListeners) listener(message);
  }

  private settle(response: Response): void {
    const pending = this.pending.get(response.id);
    if (!pending) return;
    this.pending.delete(response.id);
    clearTimeout(pending.timer);
    if (response.ok) pending.resolve(response.result);
    else pending.reject(new ChannelError(response.error));
  }

  private async answer(request: Request): Promise<void> {
    const reply = (response: Response) => this.records.send(response);
    const handler = this.handlers.get(request.method);
    if (!handler) return reply({ type: "response", id: request.id, ok: false, error: `Unknown method: ${request.method}` });
    if (this.incoming >= MAX_INCOMING) return reply({ type: "response", id: request.id, ok: false, error: "Too many requests." });
    this.incoming++;
    try {
      const result = await handler(request.params);
      reply({ type: "response", id: request.id, ok: true, result });
    } catch (error) {
      reply({ type: "response", id: request.id, ok: false, error: shortError(error) });
    } finally {
      this.incoming--;
    }
  }
}
