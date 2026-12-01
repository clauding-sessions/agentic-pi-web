// One `pi --mode rpc` process per open session, plus one control process
// (`--no-session`) for global queries. Processes start on demand, are shared
// by every browser tab, stop after an idle period, and never outnumber the
// configured limit. A crashed process is restarted on the next use, unless it
// keeps crashing.
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { RpcClient, DIALOG_METHODS, getState, type RpcClientOptions, type UiRequest } from "@pi2web/pi-rpc";
import { ProcessError, piStartError, startupDialogError } from "./process-errors.ts";
import { PiOnceError, exportPiHtml, runPiOnce, trustPiProject, type ExportPiHtml, type PiOnceOptions, type PiOnceResult, type RunPiOnce } from "./pi-once.ts";

export { ProcessError, piStartError } from "./process-errors.ts";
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
  trustProject?: (cwd: string, options: { timeoutMs: number }) => Promise<void>;
}

export type OpenTarget =
  | { sessionFile: string; cwd: string; sessionId: string }
  /** A new session `sessionId` in `cwd`, a copy of the whole file `forkFrom` (pi's `--fork`). */
  | { forkFrom: string; cwd: string; sessionId: string }
  | { cwd: string; sessionId?: string };

export class SessionProcess {
  /** Changes when pi switches the process to another session (fork, clone: ProcessManager.replaceSession). */
  sessionId: string;
  readonly cwd: string;
  readonly client: RpcClient;
  /** Started for a new session (`--session-id`), not to open an existing file. */
  readonly created: boolean;
  readonly startedAt = Date.now();
  sessionFile: string | undefined;
  lastActivityAt = Date.now();
  running = false;
  compacting = false;
  /** Open extension dialogs by request id: the session waits for the user. */
  readonly dialogs = new Map<string, UiRequest>();
  idleTimer: NodeJS.Timeout | undefined;
  closing = false;
  /** Set once pi answered its first command; a failed start is not a crash. */
  ready = false;

  constructor(sessionId: string, cwd: string, client: RpcClient, created = false) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.client = client;
    this.created = created;
  }

  get busy(): boolean {
    return this.running || this.compacting || this.dialogs.size > 0;
  }
}

/**
 * Why a process ended: `stopped` by us (idle, limit, shutdown), `exited` on its
 * own and cleanly (an extension called `ctx.shutdown()`), `crashed`, or
 * `failed` before it answered its first command.
 */
export type ExitReason = "stopped" | "exited" | "crashed" | "failed";

const CONTROL_ID = "control";
const CRASH_WINDOW_MS = 60_000;
const MAX_CRASHES = 3;

export class ProcessManager {
  private readonly options: ProcessManagerOptions;
  private readonly procs = new Map<string, SessionProcess>();
  private readonly starting = new Map<string, Promise<SessionProcess>>();
  private readonly crashes = new Map<string, number[]>();
  private readonly startListeners = new Set<(proc: SessionProcess) => void>();
  private readonly exitListeners = new Set<(proc: SessionProcess, reason: ExitReason) => void>();
  private readonly replaceListeners = new Set<(proc: SessionProcess, previousId: string) => void>();
  private stopped = false;

  constructor(options: ProcessManagerOptions) {
    this.options = options;
  }

  /** Returns the session's process, starting pi if needed. */
  open(target: OpenTarget): Promise<SessionProcess> {
    const sessionId = target.sessionId ?? randomUUID();
    if (sessionId === CONTROL_ID) return Promise.reject(new ProcessError("Invalid session id.", 400));
    // Paths come from pi's session directory, always absolute: never read as an option.
    const args =
      "sessionFile" in target
        ? ["--session", target.sessionFile]
        : "forkFrom" in target
          ? ["--fork", target.forkFrom, "--session-id", sessionId]
          : ["--session-id", sessionId];
    return this.ensure(sessionId, target.cwd, args);
  }

  /** The control process for questions that need no session (models, commands). */
  control(): Promise<SessionProcess> {
    return this.ensure(CONTROL_ID, this.options.env.HOME ?? homedir(), ["--no-session"]);
  }

  private ensure(id: string, cwd: string, args: string[]): Promise<SessionProcess> {
    const existing = this.procs.get(id);
    if (existing?.client.running && !existing.closing) {
      this.touch(existing);
      return Promise.resolve(existing);
    }
    const pending = this.starting.get(id);
    if (pending) return pending;
    const start = this.start(id, cwd, args).finally(() => this.starting.delete(id));
    this.starting.set(id, start);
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

  /** Saves "trust this folder" through pi itself (pi-once.ts); the caller checks the folder needs it. */
  trustProject(cwd: string): Promise<void> {
    const { piPath, env, trustProject = piPath && !this.stopped ? trustPiProject.bind(null, piPath, env) : undefined } = this.options;
    return trustProject ? trustProject(cwd, { timeoutMs: 30_000 }) : Promise.reject(new PiOnceError("pi is not available"));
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

  onReplace(listener: (proc: SessionProcess, previousId: string) => void): () => void {
    this.replaceListeners.add(listener);
    return () => this.replaceListeners.delete(listener);
  }

  /**
   * pi switched the process to another session (RPC fork, clone): from now on
   * it serves `sessionId`, and the session it ran has no process until opened
   * again. Refused when another process already serves that id.
   */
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
    await Promise.allSettled([...this.starting.values()]);
    await Promise.all([...this.procs.keys()].map((id) => this.close(id)));
  }

  status(): {
    sessionId: string;
    pid: number | undefined;
    cwd: string;
    busy: boolean;
    dialogs: number;
    startedAt: number;
    lastActivityAt: number;
  }[] {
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
    if (this.isCrashLooping(sessionId)) throw new ProcessError("pi keeps crashing for this session; try again in a minute.");
    if (sessionId !== CONTROL_ID) await this.makeRoom();

    const create = this.options.createClient ?? ((o: RpcClientOptions) => new RpcClient(o));
    const client = create({
      command: piPath,
      args: ["--mode", "rpc", ...(this.options.baseArgs ?? []), ...sessionArgs],
      cwd,
      env: this.options.env,
      processGroup: true,
    });
    const proc = new SessionProcess(sessionId, cwd, client, sessionArgs[0] === "--session-id");
    this.track(proc);
    try {
      await this.started(proc);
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

  /**
   * Resolves once pi answers its first get_state. pi reads stdin only after
   * the extensions' session_start handlers ran, so a dialog one of them asks
   * can never be answered (pi 1.7; docs/proposals/rpc-session-start-dialogs.md):
   * that start fails at once with a message saying so. A dialog with a timeout
   * resolves itself in pi, so that one is waited for.
   */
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
        this.recordCrash(proc.sessionId);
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
    proc.idleTimer = setTimeout(() => void this.reapIfIdle(proc), idleTimeoutMs);
    proc.idleTimer.unref();
  }

  private async reapIfIdle(proc: SessionProcess): Promise<void> {
    if (proc.closing || !proc.client.running) return;
    // Our flags come from events; ask pi too, in case an extension command is working.
    const state = await getState(proc.client, { timeoutMs: 5_000 }).catch(() => undefined);
    if (proc.busy || state?.isStreaming || state?.isCompacting) {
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

  private recordCrash(sessionId: string): void {
    const now = Date.now();
    const recent = (this.crashes.get(sessionId) ?? []).filter((t) => now - t < CRASH_WINDOW_MS);
    recent.push(now);
    this.crashes.set(sessionId, recent);
  }

  private isCrashLooping(sessionId: string): boolean {
    const now = Date.now();
    return (this.crashes.get(sessionId) ?? []).filter((t) => now - t < CRASH_WINDOW_MS).length >= MAX_CRASHES;
  }
}
