// One end of the bridge channel: JSON records, one per line (LF only, as pi's
// RPC), over a Unix socket. Both ends can ask (`req` → `res`) and tell
// (`note`). Used by the extension inside pi and by the server (BridgeHub), so
// this file has no dependencies beyond Node.
import type { Socket } from "node:net";

/** Bumped when a record changes meaning; the server refuses another version. */
export const BRIDGE_PROTOCOL = 1;
/** A system prompt with context files can be large; anything beyond this ends the channel. */
export const MAX_RECORD_BYTES = 8 * 1024 * 1024;
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

export type BridgeRecord =
  | { t: "req"; id: number; method: string; params?: unknown }
  | { t: "res"; id: number; result?: unknown; error?: string }
  | { t: "note"; event: string; data?: unknown };

export type RequestHandler = (params: unknown) => unknown;
export type NoteListener = (event: string, data: unknown) => void;

/** An answer meant for the other end; any other error is reported as "failed", never its text. */
export class BridgeError extends Error {
  override readonly name = "BridgeError";
}

const LF = 0x0a;
const NAME = /^[a-z][a-z0-9_.:-]{0,63}$/;

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout | undefined;
}

/** Reads a record from untrusted bytes: only the three shapes above pass. */
export function parseRecord(line: string): BridgeRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const r = value as Record<string, unknown>;
  const validId = Number.isSafeInteger(r.id) && (r.id as number) > 0;
  if (r.t === "req" && validId && typeof r.method === "string" && NAME.test(r.method)) {
    return { t: "req", id: r.id as number, method: r.method, params: r.params };
  }
  if (r.t === "res" && validId) {
    if (r.error !== undefined && typeof r.error !== "string") return undefined;
    return r.error !== undefined ? { t: "res", id: r.id as number, error: r.error.slice(0, 500) } : { t: "res", id: r.id as number, result: r.result };
  }
  if (r.t === "note" && typeof r.event === "string" && NAME.test(r.event)) return { t: "note", event: r.event, data: r.data };
  return undefined;
}

export class Peer {
  readonly socket: Socket;
  private readonly handlers = new Map<string, RequestHandler>();
  private readonly listeners = new Set<NoteListener>();
  private readonly closeListeners = new Set<() => void>();
  private readonly pending = new Map<number, Pending>();
  private parts: Buffer[] = [];
  private size = 0;
  private nextId = 1;
  private ended = false;

  constructor(socket: Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => this.receive(chunk));
    socket.on("error", () => this.close());
    socket.on("close", () => this.close());
  }

  get closed(): boolean {
    return this.ended;
  }

  /** Answers the other end's `method`; a later call replaces the handler. */
  handle(method: string, handler: RequestHandler): void {
    this.handlers.set(method, handler);
  }

  onNote(listener: NoteListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onClose(listener: () => void): () => void {
    if (this.ended) {
      listener();
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  /** Asks the other end; rejects on its error, on timeout (0: none), or when the channel closes. */
  request(method: string, params?: unknown, options: { timeoutMs?: number } = {}): Promise<unknown> {
    if (this.ended) return Promise.reject(new BridgeError("The bridge is not connected."));
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new BridgeError(`The bridge did not answer ${method} in time.`));
            }, timeoutMs)
          : undefined;
      timer?.unref();
      this.pending.set(id, { resolve, reject, timer });
      this.send({ t: "req", id, method, ...(params !== undefined ? { params } : {}) });
    });
  }

  notify(event: string, data?: unknown): void {
    this.send({ t: "note", event, ...(data !== undefined ? { data } : {}) });
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.parts = [];
    this.socket.destroy();
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new BridgeError("The bridge disconnected."));
    }
    this.pending.clear();
    for (const listener of this.closeListeners) listener();
    this.closeListeners.clear();
  }

  private send(record: BridgeRecord): void {
    if (this.ended) return;
    const line = JSON.stringify(record);
    if (Buffer.byteLength(line) > MAX_RECORD_BYTES) {
      // Too large for the other end, which would close the channel: answer an error instead.
      if (record.t === "res") this.send({ t: "res", id: record.id, error: "The answer is too large." });
      return;
    }
    this.socket.write(`${line}\n`);
  }

  private receive(chunk: Buffer): void {
    let start = 0;
    for (let end = chunk.indexOf(LF); end !== -1 && !this.ended; end = chunk.indexOf(LF, start)) {
      if (!this.append(chunk.subarray(start, end))) return;
      const line = Buffer.concat(this.parts).toString("utf8");
      this.parts = [];
      this.size = 0;
      this.dispatch(line);
      start = end + 1;
    }
    if (start < chunk.length && !this.ended) this.append(chunk.subarray(start));
  }

  /** Buffers a part of a record; a record over the limit ends the channel (fail closed). */
  private append(bytes: Buffer): boolean {
    this.size += bytes.length;
    if (this.size > MAX_RECORD_BYTES) {
      this.close();
      return false;
    }
    if (bytes.length > 0) this.parts.push(bytes);
    return true;
  }

  private dispatch(line: string): void {
    if (line.length === 0) return;
    const record = parseRecord(line);
    // Anything malformed means the other end is not the bridge we started.
    if (!record) return this.close();
    if (record.t === "res") {
      const pending = this.pending.get(record.id);
      if (!pending) return;
      this.pending.delete(record.id);
      clearTimeout(pending.timer);
      if (record.error !== undefined) pending.reject(new BridgeError(record.error));
      else pending.resolve(record.result);
    } else if (record.t === "note") {
      for (const listener of this.listeners) {
        try {
          listener(record.event, record.data);
        } catch {
          // One listener's failure must not stop the others or the channel.
        }
      }
    } else {
      void this.answer(record.id, record.method, record.params);
    }
  }

  private async answer(id: number, method: string, params: unknown): Promise<void> {
    const handler = this.handlers.get(method);
    if (!handler) return this.send({ t: "res", id, error: `Unknown method ${method}.` });
    try {
      const result = await handler(params);
      this.send({ t: "res", id, ...(result !== undefined ? { result } : {}) });
    } catch (error) {
      this.send({ t: "res", id, error: error instanceof BridgeError ? error.message.slice(0, 500) : "failed" });
    }
  }
}
