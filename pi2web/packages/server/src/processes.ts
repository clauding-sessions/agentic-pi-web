// One `pi --mode rpc` process per open session, plus one control process
// (`--no-session`) for global queries. Processes start on demand, are shared
// by every browser tab, stop after an idle period, and never outnumber the
// configured limit. A crashed process is restarted on the next use, unless it
// keeps crashing.
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { RpcClient, DIALOG_METHODS, getState, type RpcClientOptions } from "@pi2web/pi-rpc";
import { ProcessError, piStartError, startupDialogError } from "./process-errors.ts";
import type { BridgeLaunch, BridgeLink } from "@pi2web/bridge";
import { CrashLog, SessionProcess } from "./session-process.ts";
import { PiOnceError, exportPiHtml, runPiCli, runPiOnce, spawnPiCli, stopPiCliChildren, type ExportPiHtml, type PiCliOptions, type PiCliResult, type PiOnceOptions, type PiOnceResult, type RunPiCli, type RunPiOnce } from "./pi-once.ts";

export { ProcessError, piStartError } from "./process-errors.ts";
export { SessionProcess } from "./session-process.ts";
export { childEnv } from "./child-env.ts";

export interface ProcessLogger {
  warn(message: string): void;
}

export interface ProcessManagerOptions {
  /** Absolute path of the system pi; undefined when the startup check failed. */
  piPath: string | undefined;
  /** Arguments for every pi process, before the session arguments (e.g. `--extension`). */
  baseArgs?: readonly string[];
  /** Environment for pi, already cleaned (see childEnv). */
  env: NodeJS.ProcessEnv;
  /** Loads the bridge extension into every session and the control process (packages/bridge). */
  bridge?: { launch(): BridgeLaunch };
  /** Idle time before a session process stops; 0 keeps it running. */
  idleTimeoutMs: number;
  maxProcesses: number;
  log: ProcessLogger;
  shutdownGraceMs?: number;
  startTimeoutMs?: number;
  /** Tests replace how pi is started, and how a one-off run or an export is. */
  createClient?: (options: RpcClientOptions) => RpcClient;
  runOnce?: RunPiOnce;
  exportHtml?: ExportPiHtml;
  runCli?: RunPiCli;
}

export type OpenTarget =
  | { sessionFile: string; cwd: string; sessionId: string }
  /** A new session `sessionId` in `cwd`, a copy of the whole file `forkFrom` (pi's `--fork`). */
  | { forkFrom: string; cwd: string; sessionId: string }
  | { cwd: string; sessionId?: string };

/** Why a process ended: `stopped` by us (idle, limit, shutdown), `exited` cleanly on its own (`ctx.shutdown()`), `crashed`, or `failed` before its first answer. */
export type ExitReason = "stopped" | "exited" | "crashed" | "failed";

const CONTROL_ID = "control";

export class ProcessManager {
  private readonly options: ProcessManagerOptions;
  private readonly procs = new Map<string, SessionProcess>();
  private readonly starting = new Map<string, Promise<SessionProcess>>();
  private readonly crashes = new CrashLog();
  private readonly startListeners = new Set<(proc: SessionProcess) => void>();
  private readonly exitListeners = new Set<(proc: SessionProcess, reason: ExitReason) => void>();
  private readonly replaceListeners = new Set<(proc: SessionProcess, previousId: string) => void>();
  private readonly bridgeListeners = new Set<(proc: SessionProcess, link: BridgeLink) => void>();
  private stopped = false;

  constructor(options: ProcessManagerOptions) {
    this.options = options;
  }

  /** Returns the session's process, starting pi if needed. */
  open(target: OpenTarget): Promise<SessionProcess> {
    const sessionId = target.sessionId ?? randomUUID();
    if (sessionId === CONTROL_ID) return Promise.reject(new ProcessError("Invalid session id.", 400));
    const existing = this.procs.get(sessionId);
    if (existing && existing.client.running && !existing.closing) {
      this.touch(existing);
      return Promise.resolve(existing);
    }
    const pending = this.starting.get(sessionId);
    if (pending) return pending;
    // Paths come from pi's session directory, always absolute: never read as an option.
    const args =
      "sessionFile" in target
        ? ["--session", target.sessionFile]
        : "forkFrom" in target
          ? ["--fork", target.forkFrom, "--session-id", sessionId]
          : ["--session-id", sessionId];
    const start = this.start(sessionId, target.cwd, args).finally(() => this.starting.delete(sessionId));
    this.starting.set(sessionId, start);
    return start;
  }

  /** The control process for questions that need no session (models, commands). */
  control(): Promise<SessionProcess> {
    const existing = this.procs.get(CONTROL_ID);
    if (existing?.client.running && !existing.closing) {
      this.touch(existing);
      return Promise.resolve(existing);
    }
    const pending = this.starting.get(CONTROL_ID);
    if (pending) return pending;
    const start = this.start(CONTROL_ID, this.options.env.HOME ?? homedir(), ["--no-session"]).finally(() =>
      this.starting.delete(CONTROL_ID),
    );
    this.starting.set(CONTROL_ID, start);
    return start;
  }

  /** One short pi run outside any session (pi-once.ts); not counted against the process limit. */
  runOnce(args: readonly string[], input: string, options: PiOnceOptions): Promise<PiOnceResult> {
    const { piPath, env, runOnce } = this.options;
    if (runOnce) return runOnce(args, input, options);
    return piPath && !this.stopped ? runPiOnce(piPath, env, args, input, options) : Promise.reject(new PiOnceError("pi is not available"));
  }

  /** pi's HTML export of a session file (`pi --export`, pi-once.ts); not counted against the process limit. */
  exportHtml(sessionFile: string, outputPath: string, options: PiOnceOptions): Promise<void> {
    const { piPath, env, exportHtml = piPath && !this.stopped ? exportPiHtml.bind(null, piPath, env) : undefined } = this.options;
    return exportHtml ? exportHtml(sessionFile, outputPath, options) : Promise.reject(new PiOnceError("pi is not available"));
  }

  /** A pi CLI command (pi-once.ts); not counted against the process limit. */
  cli(args: readonly string[], options: PiCliOptions): Promise<PiCliResult> {
    const { piPath, env, runCli = piPath && !this.stopped ? runPiCli.bind(null, piPath, env) : undefined } = this.options;
    return runCli ? runCli(args, options) : Promise.reject(new PiOnceError("pi is not available"));
  }

  /** A long-running pi CLI command (`pi mcp login`), followed and stopped by the caller; stopped at shutdown; not counted. */
  spawnCli(args: readonly string[], options: { cwd: string; env?: Record<string, string> }): ReturnType<typeof spawnPiCli> {
    return spawnPiCli(this.stopped ? undefined : this.options.piPath, { ...this.options.env, ...options.env }, args, options.cwd);
  }

  /** A short-lived pi in `cwd` for one question (`--no-session`; e.g. the skills a folder loads); not counted against the limit. */
  async inspect<T>(cwd: string, args: readonly string[], work: (client: RpcClient) => Promise<T>): Promise<T> {
    const { piPath, createClient = (o: RpcClientOptions) => new RpcClient(o) } = this.options;
    if (!piPath || this.stopped) throw new ProcessError("pi is not available.");
    const client = createClient({ command: piPath, args: ["--mode", "rpc", "--no-session", ...args], cwd, env: this.options.env, processGroup: true });
    try {
      return await work(client);
    } finally {
      await client.close(1_000);
    }
  }

  /** The session's live process; never the control process. */
  get(sessionId: string): SessionProcess | undefined {
    if (sessionId === CONTROL_ID) return undefined;
    const proc = this.procs.get(sessionId);
    return proc?.client.running && !proc.closing ? proc : undefined;
  }

  /** Every live session process (the control process is none). */
  sessions(): SessionProcess[] {
    return [...this.procs.values()].filter((p) => p.sessionId !== CONTROL_ID && p.client.running && !p.closing);
  }

  /** A page that shows the session renews it; false when no process runs. */
  lease(sessionId: string): boolean {
    const proc = this.get(sessionId);
    if (proc) this.touch(proc);
    return proc !== undefined;
  }

  /** Called for every process as it starts, before pi has said anything. */
  onStart(listener: (proc: SessionProcess) => void): () => void {
    this.startListeners.add(listener);
    return () => this.startListeners.delete(listener);
  }

  onExit(listener: (proc: SessionProcess, reason: ExitReason) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  /** Called when a process's bridge has connected, before it reports anything. */
  onBridge(listener: (proc: SessionProcess, link: BridgeLink) => void): () => void {
    this.bridgeListeners.add(listener);
    return () => this.bridgeListeners.delete(listener);
  }

  onReplace(listener: (proc: SessionProcess, previousId: string) => void): () => void {
    this.replaceListeners.add(listener);
    return () => this.replaceListeners.delete(listener);
  }

  /** pi switched the process to another session (RPC fork, clone): it serves `sessionId` now; refused when another process does. */
  replaceSession(proc: SessionProcess, sessionId: string, sessionFile: string | undefined): void {
    const previousId = proc.sessionId;
    if (previousId === sessionId) return;
    if (sessionId === CONTROL_ID || this.procs.has(sessionId) || this.starting.has(sessionId)) {
      throw new ProcessError("pi switched to a session that is open already.", 500);
    }
    if (this.procs.get(previousId) === proc) this.procs.delete(previousId);
    proc.sessionId = sessionId;
    proc.sessionFile = sessionFile;
    this.procs.set(sessionId, proc);
    this.touch(proc);
    this.notify(this.replaceListeners, (listener) => listener(proc, previousId));
  }

  async close(sessionId: string): Promise<void> {
    const proc = this.procs.get(sessionId);
    if (!proc) return;
    proc.closing = true;
    clearTimeout(proc.idleTimer);
    await proc.client.close(this.options.shutdownGraceMs ?? 5_000);
  }

  /** Stops every process; called once when the server shuts down. */
  async closeAll(): Promise<void> {
    this.stopped = true;
    stopPiCliChildren();
    await Promise.allSettled([...this.starting.values()]);
    await Promise.all([...this.procs.keys()].map((id) => this.close(id)));
  }

  status(): { sessionId: string; pid: number | undefined; cwd: string; busy: boolean; dialogs: number; startedAt: number; lastActivityAt: number }[] {
    return [...this.procs.values()].map((p) => ({
      sessionId: p.sessionId,
      pid: p.client.pid,
      cwd: p.cwd,
      busy: p.busy,
      dialogs: p.dialogs.size,
      startedAt: p.startedAt,
      lastActivityAt: p.lastActivityAt,
    }));
  }

  /** Answers a dialog and forgets it, so idle shutdown can proceed. */
  async respondUi(proc: SessionProcess, id: string, response: Parameters<RpcClient["respondUi"]>[1]): Promise<void> {
    proc.dialogs.delete(id);
    this.touch(proc);
    await proc.client.respondUi(id, response);
  }

  private async start(sessionId: string, cwd: string, sessionArgs: string[]): Promise<SessionProcess> {
    const { piPath } = this.options;
    if (this.stopped) throw new ProcessError("The server is shutting down.");
    if (!piPath) throw new ProcessError("pi is not available. See the status message for how to install it.");
    if (this.crashes.looping(sessionId)) throw new ProcessError("pi keeps crashing for this session; try again in a minute.");
    if (sessionId !== CONTROL_ID) await this.makeRoom();

    const create = this.options.createClient ?? ((o: RpcClientOptions) => new RpcClient(o));
    const launch = this.options.bridge?.launch();
    const client = create({
      command: piPath,
      args: ["--mode", "rpc", ...(launch?.args ?? []), ...(this.options.baseArgs ?? []), ...sessionArgs],
      cwd,
      env: { ...this.options.env, ...launch?.env },
      processGroup: true,
    });
    const proc = new SessionProcess(sessionId, cwd, client, sessionArgs[0] === "--session-id");
    this.track(proc);
    if (launch) this.attachBridge(proc, launch);
    try {
      await this.started(proc);
      // The bridge connects during session_start, before pi answers; a short grace covers a slow socket.
      if (launch) await Promise.race([launch.connected.catch(() => undefined), delay(2_000)]);
    } catch (error) {
      proc.closing = true;
      await client.close(1_000);
      if (error instanceof ProcessError) throw error;
      this.options.log.warn(`pi failed to start in ${cwd}: ${client.stderr.trim().split("\n").pop() || "no output"}`);
      throw new ProcessError(piStartError(client.stderr) ?? "pi could not start this session.", 500);
    }
    proc.ready = true;
    this.touch(proc);
    return proc;
  }

  /** Resolves at pi's first get_state. A session_start dialog can never be answered (pi 1.7; docs/proposals/rpc-session-start-dialogs.md): fail at once; one with a timeout is waited for. */
  private async started(proc: SessionProcess): Promise<void> {
    const { client } = proc;
    let offDialog = () => {};
    try {
      await Promise.race([
        getState(client, { timeoutMs: this.options.startTimeoutMs ?? 30_000 }).then((state) => {
          proc.sessionFile = state.sessionFile;
          proc.running ||= state.isStreaming;
          proc.compacting ||= state.isCompacting;
        }),
        new Promise<never>((_, reject) => {
          offDialog = client.onUiRequest((request) => {
            if (DIALOG_METHODS.has(request.method) && typeof request.timeout !== "number") reject(startupDialogError(request));
          });
        }),
      ]);
    } finally {
      offDialog();
    }
  }

  /** A bridge that fails to connect leaves pi working without it; its key stops working when pi ends. */
  private attachBridge(proc: SessionProcess, launch: BridgeLaunch): void {
    void proc.client.exited.then(() => launch.cancel());
    launch.connected.then(
      (link) => {
        if (!proc.client.running) return link.close();
        proc.bridge = link;
        void proc.client.exited.then(() => link.close());
        this.notify(this.bridgeListeners, (listener) => listener(proc, link));
      },
      () => {
        if (proc.client.running && !proc.closing) this.options.log.warn(`pi's bridge did not connect for session ${proc.sessionId}`);
      },
    );
  }

  private track(proc: SessionProcess): void {
    const { client } = proc;
    this.procs.set(proc.sessionId, proc);
    client.onEvent((event) => {
      if (event.type === "agent_start") proc.running = true;
      else if (event.type === "agent_settled") proc.running = false;
      else if (event.type === "compaction_start") proc.compacting = true;
      else if (event.type === "compaction_end") proc.compacting = false;
      else return;
      this.touch(proc);
    });
    // pi answers a prompt that starts a run before it emits agent_start; in
    // between, the session must already count as busy, or makeRoom could stop it.
    client.onResponse(({ data }) => {
      if (typeof data !== "object" || data === null || (data as { disposition?: unknown }).disposition !== "started") return;
      proc.running = true;
      this.touch(proc);
    });
    client.onUiRequest((request) => {
      if (!DIALOG_METHODS.has(request.method)) return;
      proc.dialogs.set(request.id, request);
      // pi resolves a dialog with a timeout by itself and tells us nothing.
      const timeout = typeof request.timeout === "number" ? request.timeout : undefined;
      if (timeout) setTimeout(() => proc.dialogs.delete(request.id), timeout).unref();
    });
    void client.exited.then((exit) => {
      clearTimeout(proc.idleTimer);
      // The group may outlive pi when a tool left a command behind.
      client.kill("SIGKILL");
      if (this.procs.get(proc.sessionId) === proc) this.procs.delete(proc.sessionId);
      const clean = exit.code === 0 && exit.signal === null;
      const reason: ExitReason = !proc.ready ? "failed" : proc.closing ? "stopped" : clean ? "exited" : "crashed";
      if (reason === "crashed") {
        this.crashes.record(proc.sessionId);
        this.options.log.warn(`pi for session ${proc.sessionId} exited unexpectedly`);
      }
      this.notify(this.exitListeners, (listener) => listener(proc, reason));
    });
    // After our own listeners: theirs see the flags already updated.
    this.notify(this.startListeners, (listener) => listener(proc));
  }

  private notify<T>(listeners: Set<T>, call: (listener: T) => void): void {
    for (const listener of listeners) {
      try {
        call(listener);
      } catch {
        this.options.log.warn("a process listener failed");
      }
    }
  }

  private touch(proc: SessionProcess): void {
    proc.lastActivityAt = Date.now();
    clearTimeout(proc.idleTimer);
    const { idleTimeoutMs } = this.options;
    if (idleTimeoutMs <= 0 || proc.closing) return;
    proc.idleTimer = setTimeout(() => void this.reapIfIdle(proc), idleTimeoutMs).unref();
  }

  private async reapIfIdle(proc: SessionProcess): Promise<void> {
    if (proc.closing || !proc.client.running) return;
    // Our flags come from events; ask pi too, in case an extension command is working,
    // and the bridge, in case an extension keeps detached work alive (liveness registry).
    const [state, live] = await Promise.all([
      getState(proc.client, { timeoutMs: 5_000 }).catch(() => undefined),
      proc.bridge?.request("liveness", undefined, { timeoutMs: 5_000 }).then((answer) => answer.active, () => false),
    ]);
    if (proc.busy || state?.isStreaming || state?.isCompacting || live) {
      this.touch(proc);
      return;
    }
    await this.close(proc.sessionId);
  }

  /** At the limit, stops the least recently used idle session; refuses when all are busy. */
  private async makeRoom(): Promise<void> {
    const sessions = [...this.procs.values()].filter((p) => p.sessionId !== CONTROL_ID && !p.closing);
    const startingSessions = [...this.starting.keys()].filter((id) => id !== CONTROL_ID).length;
    if (sessions.length + startingSessions < this.options.maxProcesses) return;
    const idle = sessions.filter((p) => !p.busy).sort((a, b) => a.lastActivityAt - b.lastActivityAt)[0];
    if (!idle) throw new ProcessError("Too many sessions are busy. Stop one or wait until one finishes.");
    await this.close(idle.sessionId);
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
