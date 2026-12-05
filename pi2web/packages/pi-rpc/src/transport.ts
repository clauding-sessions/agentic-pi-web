// Where an RpcClient's records come from and go to. The usual transport is a
// `pi --mode rpc` child process (stdin/stdout JSONL); a remote PC's session
// (T12.4) carries the same records over the orchestrator's link instead.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { JsonlDecoder, encodeRecord } from "./jsonl.ts";
import type { ExitInfo } from "./errors.ts";
import type { RpcClientOptions } from "./client.ts";

export interface TransportHandlers {
  /** One record as pi wrote it, parsed but not checked. */
  onRecord(value: unknown): void;
  /** A record that could not be read (malformed, too large, cut off). */
  onProblem(problem: string): void;
}

export interface RpcTransport {
  readonly pid: number | undefined;
  /** Resolves once pi has ended and every record it wrote was delivered. */
  readonly exited: Promise<ExitInfo>;
  /** Last few KB of pi's stderr, for diagnostics only. */
  readonly stderr: string;
  /** Called once by the client before anything else. */
  start(handlers: TransportHandlers): void;
  /** Writes one record; resolves when it may take the next (backpressure). */
  write(record: Record<string, unknown>): Promise<void>;
  /** Ends pi in order; resolves when it has. */
  close(graceMs: number): Promise<ExitInfo>;
  kill(signal: NodeJS.Signals): void;
}

const STDERR_TAIL_BYTES = 8 * 1024;

/** pi as a child process: JSONL on stdin and stdout. */
export class ChildTransport implements RpcTransport {
  readonly pid: number | undefined;
  readonly exited: Promise<ExitInfo>;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly processGroup: boolean;
  private readonly maxLineBytes: number;
  private stderrTail = "";
  private done = false;
  private handlers: TransportHandlers | undefined;
  private readonly early: Buffer[] = [];
  private decoder: JsonlDecoder | undefined;

  constructor(options: RpcClientOptions) {
    this.processGroup = options.processGroup ?? false;
    this.maxLineBytes = options.maxLineBytes ?? 256 * 1024 * 1024;
    this.child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: this.processGroup,
    });
    this.pid = this.child.pid;
    this.child.stdout.on("data", (chunk: Buffer) => (this.decoder ? this.decoder.push(chunk) : this.early.push(chunk)));
    this.child.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL_BYTES);
    });
    // EPIPE after pi exits surfaces as a stream error; the exit path reports it.
    this.child.stdin.on("error", () => {});
    this.exited = new Promise((resolve) => {
      const finish = (info: ExitInfo) => {
        if (this.done) return;
        this.done = true;
        if ((this.decoder?.pendingBytes ?? 0) > 0) this.handlers?.onProblem("pi exited in the middle of a record");
        resolve(info);
      };
      // 'close' waits for stdout to drain, so no record is lost.
      this.child.on("close", (code, signal) => finish({ code, signal }));
      this.child.on("error", (spawnError) => {
        if (this.child.pid === undefined) finish({ code: null, signal: null, spawnError });
      });
    });
  }

  get stderr(): string {
    return this.stderrTail;
  }

  start(handlers: TransportHandlers): void {
    this.handlers = handlers;
    this.decoder = new JsonlDecoder({
      onLine: (line) => {
        let value: unknown;
        try {
          value = JSON.parse(line);
        } catch {
          handlers.onProblem("malformed JSON on stdout");
          return;
        }
        handlers.onRecord(value);
      },
      onOverflow: (bytes) => handlers.onProblem(`dropped a ${bytes}-byte record over the size limit`),
      maxLineBytes: this.maxLineBytes,
    });
    for (const chunk of this.early.splice(0)) this.decoder.push(chunk);
  }

  async write(record: Record<string, unknown>): Promise<void> {
    if (!this.child.stdin.write(encodeRecord(record))) {
      await Promise.race([once(this.child.stdin, "drain"), this.exited]);
    }
  }

  async close(graceMs: number): Promise<ExitInfo> {
    if (this.done) return this.exited;
    this.child.stdin.end();
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      const exit = await withTimeout(this.exited, graceMs);
      if (exit) return exit;
      this.kill(signal);
    }
    return this.exited;
  }

  kill(signal: NodeJS.Signals): void {
    const pid = this.child.pid;
    if (pid === undefined) return;
    try {
      if (this.processGroup) process.kill(-pid, signal);
      else if (!this.done) this.child.kill(signal);
    } catch {
      // ESRCH: nothing left to signal.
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
