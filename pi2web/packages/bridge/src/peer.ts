// One end of an authenticated bridge connection: requests both ways,
// correlated by id, and one-way events. Any frame that does not validate ends
// the connection (fail closed); so do too many unanswered requests.
import type { Socket } from "node:net";
import { JsonlDecoder, encodeRecord } from "@pi2web/pi-rpc/jsonl";
import { FrameSchema, MAX_ERROR_CHARS, MAX_FRAME_BYTES, type Frame } from "./protocol.ts";

export type RequestHandler = (params: unknown) => unknown;

export class BridgeError extends Error {
  override readonly name = "BridgeError";
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | undefined;
}

const MAX_PENDING = 64;
const DEFAULT_TIMEOUT_MS = 10_000;

export class BridgePeer {
  /** Resolves once the connection is gone, for whatever reason. */
  readonly closed: Promise<void>;
  private readonly socket: Socket;
  private readonly handlers = new Map<string, RequestHandler>();
  private readonly eventListeners = new Set<(name: string, data: unknown) => void>();
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private ended = false;
  private markClosed!: () => void;

  /** `leftover`: bytes read after the handshake line, which belong to the first frames. */
  constructor(socket: Socket, leftover?: Buffer) {
    this.socket = socket;
    this.closed = new Promise((resolve) => (this.markClosed = resolve));
    const decoder = new JsonlDecoder({
      maxLineBytes: MAX_FRAME_BYTES,
      onLine: (line) => this.receive(line),
      onOverflow: () => this.close(),
    });
    socket.on("data", (chunk: Buffer) => decoder.push(chunk));
    socket.on("error", () => this.close());
    socket.on("close", () => this.close());
    if (leftover?.length) decoder.push(leftover);
  }

  get open(): boolean {
    return !this.ended;
  }

  handle(method: string, handler: RequestHandler): void {
    this.handlers.set(method, handler);
  }

  onEvent(listener: (name: string, data: unknown) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  request(method: string, params?: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<unknown> {
    if (this.ended) return Promise.reject(new BridgeError("The bridge is not connected."));
    if (this.pending.size >= MAX_PENDING) return Promise.reject(new BridgeError("Too many bridge requests at once."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new BridgeError(`The bridge did not answer ${method} in time.`));
            }, timeoutMs).unref()
          : undefined;
      this.pending.set(id, { resolve, reject, timer });
      this.send({ type: "request", id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  emit(name: string, data?: unknown): void {
    if (!this.ended) this.send({ type: "event", name, ...(data === undefined ? {} : { data }) });
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.socket.destroy();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new BridgeError("The bridge connection closed."));
    }
    this.pending.clear();
    this.markClosed();
  }

  private send(frame: Frame): void {
    if (this.ended) return;
    this.socket.write(encodeRecord(frame));
  }

  private receive(line: string): void {
    if (this.ended) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.close();
      return;
    }
    const frame = FrameSchema.safeParse(parsed);
    if (!frame.success) {
      this.close();
      return;
    }
    const value = frame.data;
    if (value.type === "request") void this.answer(value.id, value.method, value.params);
    else if (value.type === "event") for (const listener of this.eventListeners) listener(value.name, value.data);
    else {
      const pending = this.pending.get(value.id);
      if (!pending) return;
      this.pending.delete(value.id);
      clearTimeout(pending.timer);
      if (value.ok) pending.resolve(value.result);
      else pending.reject(new BridgeError(value.error));
    }
  }

  private async answer(id: number, method: string, params: unknown): Promise<void> {
    const handler = this.handlers.get(method);
    try {
      if (!handler) throw new BridgeError(`Unknown bridge method: ${method}`);
      const result = await handler(params);
      this.send({ type: "response", id, ok: true, ...(result === undefined ? {} : { result }) });
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "The bridge request failed.";
      this.send({ type: "response", id, ok: false, error: message.slice(0, MAX_ERROR_CHARS) });
    }
  }
}
