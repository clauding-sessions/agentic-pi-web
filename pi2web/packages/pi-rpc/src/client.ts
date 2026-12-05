// One `pi --mode rpc` child process: correlates command responses by id,
// fans out session events and extension UI requests, honors backpressure in
// both directions and settles everything when the process ends.
import { ChildTransport, type RpcTransport } from "./transport.ts";
import { classifyValue, type RpcCommand, type RpcEvent, type UiRequest, type UiResponse } from "./protocol.ts";
import { RpcCommandError, RpcExitError, RpcTimeoutError, type ExitInfo } from "./errors.ts";

export interface RpcClientOptions {
  command: string;
  args: readonly string[];
  cwd?: string;
  /** The child's complete environment. Nothing is inherited implicitly. */
  env: NodeJS.ProcessEnv;
  /** Default deadline per command; 0 disables it. */
  requestTimeoutMs?: number;
  /** Largest stdout record kept; larger ones are dropped and reported. */
  maxLineBytes?: number;
  /**
   * Starts pi as the leader of its own process group, so signals reach the
   * commands its tools started too. The group also stays out of the server's
   * terminal: Ctrl+C stops the server, which then shuts pi down in order.
   */
  processGroup?: boolean;
}

export interface RequestOptions {
  /** Overrides the client's default; 0 waits until pi answers or exits. */
  timeoutMs?: number;
  /**
   * Called with a successful answer as it is read, before any record after it.
   * The promise settles a tick later, after events that came in the same chunk.
   */
  onAnswer?: (data: unknown) => void;
}

interface Pending {
  command: string;
  onAnswer: ((data: unknown) => void) | undefined;
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | undefined;
}

type Listener<T> = (value: T) => void;

/** A successful answer: the command it answers and its `data`. */
export interface RpcResponseInfo {
  command: string;
  data: unknown;
}

export class RpcClient {
  readonly pid: number | undefined;
  /** Resolves once the process has ended and its stdout is fully read. */
  readonly exited: Promise<ExitInfo>;

  private readonly transport: RpcTransport;
  private readonly requestTimeoutMs: number;
  private readonly pending = new Map<string, Pending>();
  private readonly eventListeners = new Set<Listener<RpcEvent>>();
  private readonly uiListeners = new Set<Listener<UiRequest>>();
  private readonly responseListeners = new Set<Listener<RpcResponseInfo>>();
  private readonly problemListeners = new Set<Listener<string>>();
  private nextId = 1;
  private writeChain: Promise<void> = Promise.resolve();
  private exitInfo: ExitInfo | undefined;

  /** A pi child process (`RpcClientOptions`), or records over another transport (a remote PC's session, T12.4). */
  constructor(options: RpcClientOptions | { transport: RpcTransport; requestTimeoutMs?: number }) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.transport = "transport" in options ? options.transport : new ChildTransport(options);
    this.pid = this.transport.pid;
    this.transport.start({ onRecord: (value) => this.handleRecord(value), onProblem: (problem) => this.report(problem) });
    this.exited = this.transport.exited.then((info) => {
      this.exitInfo = info;
      const error = new RpcExitError(info);
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
      this.pending.clear();
      return info;
    });
  }

  get running(): boolean {
    return this.exitInfo === undefined;
  }

  /** Last few KB of stderr, for diagnostics only; never parsed. */
  get stderr(): string {
    return this.transport.stderr;
  }

  /** Sends a command and resolves with its `data`, or rejects with an Rpc*Error. */
  request(command: RpcCommand, options: RequestOptions = {}): Promise<unknown> {
    if (this.exitInfo) return Promise.reject(new RpcExitError(this.exitInfo));
    const id = `p2w-${this.nextId++}`;
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    return new Promise((resolve, reject) => {
      const pending: Pending = { command: command.type, onAnswer: options.onAnswer, resolve, reject, timer: undefined };
      if (timeoutMs > 0) {
        pending.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new RpcTimeoutError(command.type, timeoutMs));
        }, timeoutMs);
      }
      this.pending.set(id, pending);
      this.write({ ...command, id }).catch((error: unknown) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(pending.timer);
        reject(error instanceof Error ? error : new Error("write to pi failed"));
      });
    });
  }

  /** Answers a dialog (`select`, `confirm`, `input`, `editor`). */
  respondUi(id: string, response: UiResponse): Promise<void> {
    if (this.exitInfo) return Promise.reject(new RpcExitError(this.exitInfo));
    return this.write({ type: "extension_ui_response", id, ...response });
  }

  onEvent(listener: Listener<RpcEvent>): () => void {
    return subscribe(this.eventListeners, listener);
  }

  onUiRequest(listener: Listener<UiRequest>): () => void {
    return subscribe(this.uiListeners, listener);
  }

  /**
   * Every successful answer to a request, before the caller sees it. pi
   * answers a prompt that starts a run before it emits `agent_start`, so a
   * watcher of the session's state learns of the run here first.
   */
  onResponse(listener: Listener<RpcResponseInfo>): () => void {
    return subscribe(this.responseListeners, listener);
  }

  /** Protocol problems: malformed records, unmatched responses, dropped records. */
  onProblem(listener: Listener<string>): () => void {
    return subscribe(this.problemListeners, listener);
  }

  /**
   * Orderly shutdown as pi documents it: close stdin, then SIGTERM, then
   * SIGKILL, each after `graceMs` without an exit.
   */
  close(graceMs = 3_000): Promise<ExitInfo> {
    if (this.exitInfo) return Promise.resolve(this.exitInfo);
    return this.transport.close(graceMs).then(() => this.exited);
  }

  /**
   * Signals pi, or its whole process group. Also valid after pi exited: a
   * group can outlive its leader when a tool left a command running.
   */
  kill(signal: NodeJS.Signals = "SIGTERM"): void {
    this.transport.kill(signal);
  }

  private write(record: Record<string, unknown>): Promise<void> {
    const result = this.writeChain.then(async () => {
      if (this.exitInfo) throw new RpcExitError(this.exitInfo);
      await this.transport.write(record);
    });
    this.writeChain = result.catch(() => {});
    return result;
  }

  private handleRecord(value: unknown): void {
    const inbound = classifyValue(value);
    switch (inbound.kind) {
      case "response": {
        const { id, command, success, data, error } = inbound.record;
        const pending = id === undefined ? undefined : this.pending.get(id);
        if (!pending || id === undefined) {
          // A parse failure has no id; a late answer after a timeout lands here too.
          this.report(success ? `unmatched response to ${command}` : `pi rejected a record: ${error ?? command}`);
          return;
        }
        this.pending.delete(id);
        clearTimeout(pending.timer);
        if (success) {
          emit(this.responseListeners, { command, data }, this.listenerFailed);
          if (pending.onAnswer) emit(new Set([pending.onAnswer]), data, this.listenerFailed);
          pending.resolve(data);
        }
        else pending.reject(new RpcCommandError(command, error ?? `${command} failed`));
        return;
      }
      case "ui":
        emit(this.uiListeners, inbound.record, this.listenerFailed);
        return;
      case "event":
        emit(this.eventListeners, inbound.record, this.listenerFailed);
        return;
      case "invalid":
        this.report(inbound.reason);
    }
  }

  private report(problem: string): void {
    emit(this.problemListeners, problem);
  }

  private readonly listenerFailed = (error: unknown): void => {
    this.report(`a listener threw: ${error instanceof Error ? error.name : "non-error value"}`);
  };
}

function subscribe<T>(set: Set<Listener<T>>, listener: Listener<T>): () => void {
  set.add(listener);
  return () => set.delete(listener);
}

/** Calls every listener; a throwing one must not break the read loop for the others. */
function emit<T>(set: Set<Listener<T>>, value: T, onError?: (error: unknown) => void): void {
  for (const listener of set) {
    try {
      listener(value);
    } catch (error) {
      onError?.(error);
    }
  }
}
