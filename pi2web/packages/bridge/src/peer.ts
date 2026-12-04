// One end of the bridge channel after the handshake: numbered calls with a
// timeout, answers, and one-way notifications. Both the extension and the
// server use it; neither trusts the other's frames beyond their shape.
import type { Frame } from "./protocol.ts";

export type Handler = (params: unknown) => unknown;

/** At most this many calls wait for an answer at once; more are refused. */
export const MAX_PENDING_CALLS = 64;
const MAX_ERROR_CHARS = 300;

export class BridgeCallError extends Error {
  override name = "BridgeCallError";
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class Peer {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly send: (frame: Frame) => void;
  private readonly handlers: ReadonlyMap<string, Handler>;
  private readonly onNotify: (method: string, params: unknown) => void;
  private closed = false;

  constructor(options: { send: (frame: Frame) => void; handlers: ReadonlyMap<string, Handler>; onNotify?: (method: string, params: unknown) => void }) {
    this.send = options.send;
    this.handlers = options.handlers;
    this.onNotify = options.onNotify ?? (() => {});
  }

  call(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.closed) return Promise.reject(new BridgeCallError("The bridge is not connected."));
    if (this.pending.size >= MAX_PENDING_CALLS) return Promise.reject(new BridgeCallError("Too many bridge calls are waiting."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeCallError(`The bridge did not answer ${method} in time.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send(params === undefined ? { type: "call", id, method } : { type: "call", id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    if (!this.closed) this.send(params === undefined ? { type: "notify", method } : { type: "notify", method, params });
  }

  receive(frame: Frame): void {
    if (this.closed) return;
    switch (frame.type) {
      case "call":
        void this.answer(frame.id, frame.method, frame.params);
        return;
      case "result":
      case "error": {
        const pending = this.pending.get(frame.id);
        if (!pending) return;
        this.pending.delete(frame.id);
        clearTimeout(pending.timer);
        if (frame.type === "result") pending.resolve(frame.result);
        else pending.reject(new BridgeCallError(frame.message.slice(0, MAX_ERROR_CHARS)));
        return;
      }
      case "notify":
        this.onNotify(frame.method, frame.params);
        return;
      default:
        // hello and welcome belong to the handshake, not here.
        return;
    }
  }

  /** Fails every waiting call; later calls fail at once. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new BridgeCallError("The bridge disconnected."));
    }
    this.pending.clear();
  }

  private async answer(id: number, method: string, params: unknown): Promise<void> {
    const handler = this.handlers.get(method);
    if (!handler) {
      this.send({ type: "error", id, message: `Unknown bridge method: ${method.slice(0, 100)}` });
      return;
    }
    try {
      const result = await handler(params);
      if (!this.closed) this.send(result === undefined ? { type: "result", id } : { type: "result", id, result });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The bridge call failed.";
      if (!this.closed) this.send({ type: "error", id, message: message.slice(0, MAX_ERROR_CHARS) || "The bridge call failed." });
    }
  }
}
