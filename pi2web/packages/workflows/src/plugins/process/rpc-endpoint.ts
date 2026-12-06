// One side of the plugin process's connection (T9.5/3), on a main thread: calls
// to the other side, asynchronous or synchronous, and the methods it answers.
// A synchronous call blocks this thread in `Atomics.wait` until the relay
// worker (relay-worker.ts) delivers the answer or the time runs out. While it
// waits, it answers the other side's requests for methods with a synchronous
// handler, so two synchronous calls in opposite directions never deadlock;
// everything else it received meanwhile is handled right after.
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from "node:worker_threads";
import { decode, encode, type Message, type WireError } from "./frames.ts";
import type { RelayData, RelayEvent } from "./relay-worker.ts";
import { fromWire, toWire } from "./wire-errors.ts";

const RELAY = new URL("./relay-worker.ts", import.meta.url);

export class RpcClosedError extends Error {
  constructor(message = "The plugin process stopped") {
    super(message);
    this.name = "RpcClosedError";
  }
}

export class RpcTimeoutError extends Error {
  constructor(method: string) {
    super(`The plugin process did not answer ${method} in time`);
    this.name = "RpcTimeoutError";
  }
}

export interface RequestMeta {
  /** Aborted when the caller cancels the request or the connection closes. */
  signal: AbortSignal;
}

type ClosedEvent = Extract<RelayEvent, { closed: true }>;
type AsyncHandler = (params: unknown, meta: RequestMeta) => unknown;
type SyncHandler = (params: unknown) => unknown;
type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer?: NodeJS.Timeout };

export class RpcEndpoint {
  readonly #worker: Worker;
  readonly #port: MessagePort;
  readonly #counter: Int32Array;
  readonly #pending = new Map<number, Pending>();
  readonly #handlers = new Map<string, AsyncHandler>();
  readonly #syncHandlers = new Map<string, SyncHandler>();
  readonly #notifications = new Map<string, (params: unknown) => void>();
  readonly #running = new Map<number, AbortController>();
  readonly #closeListeners: ((event: ClosedEvent) => void)[] = [];
  #nextId = 1;
  #closed = false;
  readonly #holdsProcess: boolean;
  /** The plugin process's pid (server side), once started. */
  pid?: number;

  /** `mode` "server" starts the plugin process from `entry`; "plugin" connects inside it. */
  constructor(mode: RelayData["mode"], entry?: string) {
    const { port1, port2 } = new MessageChannel();
    this.#counter = new Int32Array(new SharedArrayBuffer(4));
    this.#port = port1;
    const data: RelayData = { mode, ...(entry ? { entry } : {}), port: port2, counter: this.#counter };
    this.#worker = new Worker(RELAY, { workerData: data, transferList: [port2] });
    this.#worker.on("error", () => this.#close({ closed: true, code: null, signal: null }));
    this.#port.on("message", (value: Uint8Array | RelayEvent) => this.#receive(value));
    // The server side keeps its process alive only while a call is open; the plugin process lives on its connection.
    this.#holdsProcess = mode === "plugin";
    this.#updateRef();
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** A method the other side may call; the handler may answer late. */
  handle(method: string, handler: AsyncHandler): void {
    this.#handlers.set(method, handler);
  }

  /** A method answered at once, also while this side waits in a synchronous call. */
  handleSync(method: string, handler: SyncHandler): void {
    this.#syncHandlers.set(method, handler);
  }

  onNotify(method: string, listener: (params: unknown) => void): void {
    this.#notifications.set(method, listener);
  }

  onClose(listener: (event: ClosedEvent) => void): void {
    this.#closeListeners.push(listener);
  }

  notify(method: string, params: unknown): void {
    if (!this.#closed) this.#send({ kind: "notify", method, params });
  }

  request(method: string, params: unknown, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<unknown> {
    if (this.#closed) return Promise.reject(new RpcClosedError());
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const entry: Pending = { resolve, reject };
      if (options.timeoutMs !== undefined) entry.timer = setTimeout(() => this.#settle(id, undefined, new RpcTimeoutError(method)), options.timeoutMs);
      this.#pending.set(id, entry);
      this.#updateRef();
      const abort = () => this.notify("$cancel", { id });
      options.signal?.addEventListener("abort", abort, { once: true });
      const done = () => options.signal?.removeEventListener("abort", abort);
      entry.resolve = (value) => { done(); resolve(value); };
      entry.reject = (error) => { done(); reject(error); };
      this.#send({ kind: "request", id, method, params });
    });
  }

  /** Blocks this thread until the answer comes; throws RpcTimeoutError after `timeoutMs`. */
  requestSync(method: string, params: unknown, timeoutMs: number): unknown {
    if (this.#closed) throw new RpcClosedError();
    const id = this.#nextId++;
    const deadline = Date.now() + timeoutMs;
    const deferred: (Uint8Array | RelayEvent)[] = [];
    this.#send({ kind: "request", id, method, params });
    try {
      for (;;) {
        const seen = Atomics.load(this.#counter, 0);
        for (let next = receiveMessageOnPort(this.#port); next; next = receiveMessageOnPort(this.#port)) {
          const value = next.message as Uint8Array | RelayEvent;
          if (!(value instanceof Uint8Array)) {
            if ("started" in value) {
              this.pid = value.pid;
              continue;
            }
            deferred.push(value);
            throw new RpcClosedError();
          }
          const message = decode(value);
          if (message?.kind === "response" && message.id === id) {
            if (message.ok) return message.value;
            throw fromWire(message.error);
          }
          if (message?.kind === "request" && this.#syncHandlers.has(message.method)) this.#answerSync(message);
          else deferred.push(value);
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new RpcTimeoutError(method);
        Atomics.wait(this.#counter, 0, seen, remaining);
      }
    } finally {
      // What arrived meanwhile is handled in order, before the next message from the port.
      if (deferred.length) queueMicrotask(() => { for (const value of deferred) this.#receive(value); });
    }
  }

  /** Ends the connection (and, on the server side, the plugin process). */
  close(): void {
    if (this.#closed) return;
    // Directly: the relay may be gone before it reads a message, and the process may be stuck.
    if (this.pid !== undefined) {
      try {
        process.kill(this.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    this.#close({ closed: true, code: null, signal: "SIGKILL" });
  }

  #send(message: Message): void {
    this.#worker.postMessage(encode(message));
  }

  #receive(value: Uint8Array | RelayEvent): void {
    if (!(value instanceof Uint8Array)) {
      if ("started" in value) this.pid = value.pid;
      else this.#close(value);
      return;
    }
    const message = decode(value);
    if (!message || this.#closed) return;
    if (message.kind === "response") {
      this.#settle(message.id, message.ok ? message.value : undefined, message.ok ? undefined : fromWire(message.error));
    } else if (message.kind === "notify") {
      if (message.method === "$cancel") this.#running.get((message.params as { id?: number } | null)?.id ?? -1)?.abort();
      else this.#notifications.get(message.method)?.(message.params);
    } else if (this.#syncHandlers.has(message.method)) {
      this.#answerSync(message);
    } else {
      void this.#answerAsync(message);
    }
  }

  #answerSync(message: Extract<Message, { kind: "request" }>): void {
    const handler = this.#syncHandlers.get(message.method);
    try {
      if (!handler) throw new Error(`unknown method ${message.method}`);
      this.#send({ kind: "response", id: message.id, ok: true, value: handler(message.params) });
    } catch (error) {
      this.#send({ kind: "response", id: message.id, ok: false, error: toWire(error) });
    }
  }

  async #answerAsync(message: Extract<Message, { kind: "request" }>): Promise<void> {
    const handler = this.#handlers.get(message.method);
    const controller = new AbortController();
    this.#running.set(message.id, controller);
    let answer: Message;
    try {
      if (!handler) throw new Error(`unknown method ${message.method}`);
      answer = { kind: "response", id: message.id, ok: true, value: await handler(message.params, { signal: controller.signal }) };
    } catch (error) {
      answer = { kind: "response", id: message.id, ok: false, error: toWire(error) as WireError };
    } finally {
      this.#running.delete(message.id);
    }
    if (!this.#closed) this.#send(answer);
  }

  #updateRef(): void {
    if (this.#closed) return;
    if (this.#holdsProcess || this.#pending.size > 0) {
      this.#worker.ref();
      this.#port.ref();
    } else {
      this.#worker.unref();
      this.#port.unref();
    }
  }

  #settle(id: number, value: unknown, error: Error | undefined): void {
    const entry = this.#pending.get(id);
    if (!entry) return;
    this.#pending.delete(id);
    this.#updateRef();
    if (entry.timer) clearTimeout(entry.timer);
    if (error) entry.reject(error);
    else entry.resolve(value);
  }

  #close(event: ClosedEvent): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const id of [...this.#pending.keys()]) this.#settle(id, undefined, new RpcClosedError());
    for (const controller of this.#running.values()) controller.abort();
    this.#port.close();
    void this.#worker.terminate();
    for (const listener of this.#closeListeners) listener(event);
  }
}
