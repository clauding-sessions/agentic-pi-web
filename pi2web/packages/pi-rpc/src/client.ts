// One `pi --mode rpc` child process: correlates command responses by id,
// fans out session events and extension UI requests, honors backpressure in
// both directions and settles everything when the process ends.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { JsonlDecoder, encodeRecord } from "./jsonl.ts";
import { classify, type RpcCommand, type RpcEvent, type UiRequest, type UiResponse } from "./protocol.ts";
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

const STDERR_TAIL_BYTES = 8 * 1024;

export class RpcClient {
  readonly pid: number | undefined;
  /** Resolves once the process has ended and its stdout is fully read. */
  readonly exited: Promise<ExitInfo>;

  private readonly child: ChildProcessWithoutNullStreams;
  private readonly processGroup: boolean;
  private readonly requestTimeoutMs: number;
  private readonly pending = new Map<string, Pending>();
  private readonly eventListeners = new Set<Listener<RpcEvent>>();
  private readonly uiListeners = new Set<Listener<UiRequest>>();
  private readonly responseListeners = new Set<Listener<RpcResponseInfo>>();
  private readonly problemListeners = new Set<Listener<string>>();
  private nextId = 1;
  private writeChain: Promise<void> = Promise.resolve();
  private exitInfo: ExitInfo | undefined;
  private stderrTail = "";

  constructor(options: RpcClientOptions) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.processGroup = options.processGroup ?? false;
    this.child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: this.processGroup,
    });
    this.pid = this.child.pid;

    const decoder = new JsonlDecoder({
      onLine: (line) => this.handleLine(line),
      onOverflow: (bytes) => this.report(`dropped a ${bytes}-byte record over the size limit`),
      maxLineBytes: options.maxLineBytes ?? 256 * 1024 * 1024,
    });
    this.child.stdout.on("data", (chunk: Buffer) => decoder.push(chunk));
    this.child.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL_BYTES);
    });
    // EPIPE after pi exits surfaces as a stream error; the exit path reports it.
    this.child.stdin.on("error", () => {});

    this.exited = new Promise((resolve) => {
      const finish = (info: ExitInfo) => {
        if (this.exitInfo) return;
        if (decoder.pendingBytes > 0) this.report("pi exited in the middle of a record");
        this.exitInfo = info;
        const error = new RpcExitError(info);
        for (const pending of this.pending.values()) {
          clearTimeout(pending.timer);
          pending.reject(error);
        }
        this.pending.clear();
        resolve(info);
      };
      // 'close' waits for stdout to drain, so no record is lost.
      this.child.on("close", (code, signal) => finish({ code, signal }));
      this.child.on("error", (spawnError) => {
        if (this.child.pid === undefined) finish({ code: null, signal: null, spawnError });
      });
    });
  }

  get running(): boolean {
    return this.exitInfo === undefined;
  }

  /** Last few KB of stderr, for diagnostics only; never parsed. */
  get stderr(): string {
    return this.stderrTail;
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
  async close(graceMs = 3_000): Promise<ExitInfo> {
    if (this.exitInfo) return this.exitInfo;
    this.child.stdin.end();
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      const exit = await withTimeout(this.exited, graceMs);
      if (exit) return exit;
      this.kill(signal);
    }
    return this.exited;
  }

  /**
   * Signals pi, or its whole process group. Also valid after pi exited: a
   * group can outlive its leader when a tool left a command running.
   */
  kill(signal: NodeJS.Signals = "SIGTERM"): void {
    const pid = this.child.pid;
    if (pid === undefined) return;
    try {
      if (this.processGroup) process.kill(-pid, signal);
      else if (this.running) this.child.kill(signal);
    } catch {
      // ESRCH: nothing left to signal.
    }
  }

  private write(record: Record<string, unknown>): Promise<void> {
    const line = encodeRecord(record);
    const result = this.writeChain.then(async () => {
      if (this.exitInfo) throw new RpcExitError(this.exitInfo);
      if (!this.child.stdin.write(line)) {
        await Promise.race([once(this.child.stdin, "drain"), this.exited]);
      }
    });
    this.writeChain = result.catch(() => {});
    return result;
  }

  private handleLine(line: string): void {
    const inbound = classify(line);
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

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
