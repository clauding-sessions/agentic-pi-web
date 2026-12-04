// One `pi --mode rpc` on the remote PC, as the runner drives it. Unlike the
// server's RpcClient it does not own the command ids: the orchestrator's
// records go to pi as they came and pi's go back as pi wrote them. The runner
// sends a few commands of its own (state, model) with ids of its own prefix;
// their answers stay here. pi runs as the leader of its own process group, so
// stopping it reaches what its tools started.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { DIALOG_METHODS, JsonlDecoder, encodeRecord } from "@pi2web/pi-rpc";
import { LIMITS, RpcFrameSchema } from "@pi2web/remote-protocol";
import { RUNNER_ID_PREFIX } from "./commands.ts";

export type PiRecord = { type: string } & Record<string, unknown>;
export type PiOutput = { kind: "record"; record: PiRecord } | { kind: "dropped"; bytes: number };

export interface PiProcessOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  onOutput(output: PiOutput): void;
}

/** Room for the session frame's envelope (`{"type":"rpc","seq":…,"frame":…}`). */
const ENVELOPE_BYTES = 1024;

export class PiProcess {
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly own = new Map<string, { resolve(data: unknown): void; reject(error: Error): void }>();
  private nextId = 1;
  private writing: Promise<void> = Promise.resolve();
  private ended = false;
  /** What the session is doing, from pi's records. */
  running = false;
  readonly dialogs = new Set<string>();
  stderrTail = "";

  constructor(options: PiProcessOptions) {
    this.child = spawn(options.command, ["--mode", "rpc", ...options.args], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const decoder = new JsonlDecoder({
      maxLineBytes: LIMITS.sessionFrameBytes - ENVELOPE_BYTES,
      onOverflow: (bytes) => options.onOutput({ kind: "dropped", bytes }),
      onLine: (line) => {
        const record = parse(line);
        if (record && !this.ownAnswer(record)) {
          this.observe(record);
          options.onOutput({ kind: "record", record });
        }
      },
    });
    this.child.stdout.on("data", (chunk: Buffer) => decoder.push(chunk));
    this.child.stderr.on("data", (chunk: Buffer) => (this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-4096)));
    this.child.stdin.on("error", () => undefined);
    this.exited = new Promise((resolve) => {
      const finish = (code: number | null, signal: NodeJS.Signals | null) => {
        if (this.ended) return;
        this.ended = true;
        for (const pending of this.own.values()) pending.reject(new Error("pi exited."));
        this.own.clear();
        this.signal("SIGKILL");
        resolve({ code, signal });
      };
      this.child.on("close", finish);
      this.child.on("error", () => finish(null, null));
    });
  }

  get alive(): boolean {
    return !this.ended;
  }

  /** A record to pi's stdin, in order, honouring back-pressure. */
  write(record: Record<string, unknown>): Promise<void> {
    const line = encodeRecord(record);
    this.writing = this.writing.then(async () => {
      if (this.ended) return;
      if (!this.child.stdin.write(line)) await Promise.race([once(this.child.stdin, "drain"), this.exited]);
    });
    return this.writing;
  }

  /** The runner's own command; its answer is not forwarded. */
  request(command: PiRecord, timeoutMs = 30_000): Promise<unknown> {
    if (this.ended) return Promise.reject(new Error("pi exited."));
    const id = `${RUNNER_ID_PREFIX}${this.nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.own.delete(id);
        reject(new Error(`pi did not answer ${command.type}.`));
      }, timeoutMs);
      this.own.set(id, {
        resolve: (data) => (clearTimeout(timer), resolve(data)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      void this.write({ ...command, id });
    });
  }

  private ownAnswer(record: PiRecord): boolean {
    if (record.type !== "response" || typeof record.id !== "string" || !record.id.startsWith(RUNNER_ID_PREFIX)) return false;
    const pending = this.own.get(record.id);
    this.own.delete(record.id);
    if (record.success === true) pending?.resolve(record.data);
    else pending?.reject(new Error(typeof record.error === "string" ? record.error.slice(0, 300) : "pi refused the command."));
    return true;
  }

  private observe(record: PiRecord): void {
    if (record.type === "agent_start") this.running = true;
    else if (record.type === "agent_settled") this.running = false;
    else if (record.type === "response" && (record.data as { disposition?: unknown } | undefined)?.disposition === "started") this.running = true;
    else if (record.type === "extension_ui_request" && typeof record.id === "string" && DIALOG_METHODS.has(String(record.method))) {
      const id = record.id;
      this.dialogs.add(id);
      // pi resolves a dialog with its own timeout by itself; the runner adds none (PLAN §7.9).
      if (typeof record.timeout === "number") setTimeout(() => this.dialogs.delete(id), record.timeout).unref();
    }
  }

  /** The orchestrator answered a dialog. */
  answered(id: string): void {
    this.dialogs.delete(id);
  }

  /** Close stdin, then SIGTERM, then SIGKILL to the group, each after `graceMs`. */
  async stop(graceMs = 3_000): Promise<void> {
    if (this.ended) return;
    this.child.stdin.end();
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      const done = await Promise.race([this.exited.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), graceMs).unref())]);
      if (done) return;
      this.signal(signal);
    }
    await this.exited;
  }

  private signal(signal: NodeJS.Signals): void {
    const pid = this.child.pid;
    if (pid === undefined) return;
    try {
      process.kill(-pid, signal);
    } catch {
      // ESRCH: the group is gone.
    }
  }
}

function parse(line: string): PiRecord | undefined {
  try {
    // What the orchestrator's schema would refuse is not sent: it would close the channel on every resend.
    const parsed = RpcFrameSchema.safeParse(JSON.parse(line));
    if (parsed.success) return parsed.data as PiRecord;
  } catch {
    // pi writes only JSON on stdout; anything else is not forwarded.
  }
  return undefined;
}
