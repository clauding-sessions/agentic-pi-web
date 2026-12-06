// One `pi --mode rpc` process per open session, plus one control process
// (`--no-session`) for global queries. Processes start on demand, are shared
// by every browser tab, stop after an idle period, and never outnumber the
// configured limit. A crashed process is restarted on the next use, unless it
// keeps crashing.
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { RpcClient, DIALOG_METHODS, getState, type RpcClientOptions } from "@pi2web/pi-rpc";
import type { BridgeLink } from "@pi2web/bridge/host";
import { CrashLog } from "./crash-log.ts";
import { Lifecycles, observeForDebug } from "./lifecycle.ts";
import { ProcessError, piStartError, waitStarted } from "./process-errors.ts";
import { SessionProcess } from "./session-process.ts";
import { writePromptFiles } from "./prompt-files.ts";
import { CHAT_ONLY_RELATION, sessionRelation, type SessionRelation } from "./session-relation.ts";
import { startRemote, type RemoteSessionHost } from "./remote-host.ts";
import { PiOnceError, exportPiHtml, runPiCli, runPiOnce, spawnPiCli, stopPiCliChildren, type ExportPiHtml, type PiCliOptions, type PiCliResult, type PiOnceOptions, type PiOnceResult, type RunPiCli, type RunPiOnce } from "./pi-once.ts";


export interface ProcessLogger {
  warn(message: string): void;
}

export interface ProcessManagerOptions {
  /** Absolute path of the system pi; undefined when the startup check failed. */
  piPath: string | undefined;
  /** Arguments for every pi process, before the session arguments (e.g. `--extension`). */
  baseArgs?: readonly string[];
  /** Gives every session and control process its bridge (@pi2web/bridge/host); without it pi runs without the bridge. */
  bridge?: { issue(): BridgeLink | undefined };
  /** Whether the settings leave built-in MCP and tool search on in a folder (subagent-relation). */
  builtins?: (cwd: string) => Promise<{ mcp: boolean; toolSearch: boolean }>;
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
  runCli?: RunPiCli;
}

export type OpenTarget =
  /** `args`: pi options for this start only (a new subagent's model), ignored when the session runs already. */
  | { sessionFile: string; cwd: string; sessionId: string; args?: readonly string[] }
  /** A new session `sessionId` in `cwd`, a copy of the whole file `forkFrom` (pi's `--fork`). */
  | { forkFrom: string; cwd: string; sessionId: string }
  /** `chatOnly`: a new session pinned to Chat only, started without tools (session-relation.ts). `toolNames`: a remote session's preset, given at its start. */
  | { cwd: string; sessionId?: string; chatOnly?: boolean; toolNames?: readonly string[] };

/** Why a process ended: `stopped` by us (idle, limit, shutdown), `exited` cleanly on its own (`ctx.shutdown()`), `crashed`, or `failed` before its first answer. */
export type ExitReason = "stopped" | "exited" | "crashed" | "failed";

const CONTROL_ID = "control";

export class ProcessManager {
  private readonly options: ProcessManagerOptions;
  private readonly procs = new Map<string, SessionProcess>();
  private readonly starting = new Map<string, Promise<SessionProcess>>();
  private readonly crashes = new CrashLog();
  /** Each session id's starts and last stop, for the Debug panel. */
  readonly lifecycles = new Lifecycles();
  private readonly startListeners = new Set<(proc: SessionProcess) => void>();
  private readonly exitListeners = new Set<(proc: SessionProcess, reason: ExitReason) => void>();
  private readonly replaceListeners = new Set<(proc: SessionProcess, previousId: string) => void>();
  private readonly dismissListeners = new Set<(proc: SessionProcess, id: string) => void>();
  private stopped = false;
  private remoteHost: RemoteSessionHost | undefined;
  /** Subagent runs going (queued or running); the subagents module answers it, the session routes report it. */
  activeSubagents: () => readonly { sessionId: string; parentSessionId: string }[] = () => [];

  constructor(options: ProcessManagerOptions) {
    this.options = options;
  }

  /** Sessions on remote PCs open through `host` (modules/remote, T12.4). */
  setRemoteHost(host: RemoteSessionHost | undefined): void { this.remoteHost = host; }

  /** Returns the session's process, starting pi if needed. */
  open(target: OpenTarget): Promise<SessionProcess> {
    const host = this.remoteHost;
    if (host && ((target.sessionId && host.ownsSession(target.sessionId)) || host.ownsPath(target.cwd))) return this.openRemote(host, target);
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
        ? ["--session", target.sessionFile, ...(target.args ?? [])]
        : "forkFrom" in target
          ? ["--fork", target.forkFrom, "--session-id", sessionId]
          : ["--session-id", sessionId];
    // A side chat's, subagent's or Chat-only session's file says how pi runs it, every time it opens.
    // A copy of a Chat-only session is Chat only from its first start.
    const { builtins } = this.options;
    const relation =
      "sessionFile" in target
        ? sessionRelation(target.sessionFile, builtins && (() => builtins(target.cwd)))
        : "forkFrom" in target
          ? sessionRelation(target.forkFrom).then((r) => (r?.kind === "chat-only" ? r : undefined), () => undefined)
          : Promise.resolve(target.chatOnly ? CHAT_ONLY_RELATION : undefined);
    const start = relation.then((r) => this.start(sessionId, target.cwd, args, r)).finally(() => this.starting.delete(sessionId));
    this.starting.set(sessionId, start);
    return start;
  }

  /** A session on a remote PC: the host starts or resumes it there; kept here like a local one, outside the local limit. */
  private openRemote(host: RemoteSessionHost, target: OpenTarget): Promise<SessionProcess> {
    const known = target.sessionId ? (this.get(target.sessionId) ?? this.starting.get(target.sessionId)) : undefined;
    if (known) return Promise.resolve(known).then((proc) => (this.touch(proc), proc));
    if (this.stopped) return Promise.reject(new ProcessError("The server is shutting down."));
    const key = target.sessionId ?? `remote-new-${randomUUID()}`;
    const manager = { track: (proc: SessionProcess) => this.track(proc), startTimeoutMs: this.options.startTimeoutMs ?? 30_000 };
    const start = startRemote(host, target, manager).then((proc) => (this.touch(proc), proc)).finally(() => this.starting.delete(key));
    this.starting.set(key, start);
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

  /** A long-running pi CLI command (`pi mcp login`, `pi auth login` in a terminal), followed and stopped by the caller; stopped at shutdown; not counted. */
  spawnCli(args: readonly string[], options: { cwd: string; env?: Record<string, string>; terminal?: boolean }): ReturnType<typeof spawnPiCli> {
    return spawnPiCli(this.stopped ? undefined : this.options.piPath, { ...this.options.env, ...options.env }, args, options.cwd, options.terminal);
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
    proc.closingAt ??= Date.now();
    clearTimeout(proc.idleTimer);
    await proc.client.close(this.options.shutdownGraceMs ?? 5_000);
  }

  /** Stops every process; called once when the server shuts down. A remote PC's pi works on and reports after the next start (PLAN §7.9). */
  async closeAll(): Promise<void> {
    this.stopped = true;
    stopPiCliChildren();
    await Promise.allSettled([...this.starting.values()]);
    await Promise.all([...this.procs.values()].filter((p) => !p.remote).map((p) => this.close(p.sessionId)));
  }

  /** For the Debug panel: every process held (closing ones and the control process too), and the session ids starting now. */
  all(): SessionProcess[] {
    return [...this.procs.values()];
  }
  startingIds(): string[] {
    return [...this.starting.keys()].filter((id) => id !== CONTROL_ID);
  }

  /** Called when a dialog pi closed by itself is forgotten (dismissUi). */
  onUiDismissed(listener: (proc: SessionProcess, id: string) => void): () => void {
    this.dismissListeners.add(listener);
    return () => this.dismissListeners.delete(listener);
  }

  /** Forgets a dialog pi closed without telling RPC (one with an abort signal, after Stop), so pages close it too. */
  dismissUi(proc: SessionProcess, id: string): void {
    if (!proc.dialogs.delete(id)) return;
    this.touch(proc);
    this.notify(this.dismissListeners, (listener) => listener(proc, id));
  }

  /** Answers a dialog and forgets it, so idle shutdown can proceed. */
  async respondUi(proc: SessionProcess, id: string, response: Parameters<RpcClient["respondUi"]>[1]): Promise<void> {
    proc.dialogs.delete(id);
    this.touch(proc);
    await proc.client.respondUi(id, response);
  }

  private async start(sessionId: string, cwd: string, sessionArgs: string[], relation?: SessionRelation): Promise<SessionProcess> {
    const { piPath } = this.options;
    if (this.stopped) throw new ProcessError("The server is shutting down.");
    if (!piPath) throw new ProcessError("pi is not available. See the status message for how to install it.");
    if (this.crashes.isLooping(sessionId)) throw new ProcessError("pi keeps crashing for this session; try again in a minute.");
    if (sessionId !== CONTROL_ID) await this.makeRoom(sessionId);

    const prompts = writePromptFiles(relation?.systemPrompt, relation?.appendSystemPrompt);
    const bridge = this.options.bridge?.issue();
    const create = this.options.createClient ?? ((o: RpcClientOptions) => new RpcClient(o));
    const client = create({
      command: piPath,
      args: ["--mode", "rpc", ...(bridge?.args ?? []), ...(this.options.baseArgs ?? []), ...sessionArgs, ...(relation?.args ?? []), ...prompts.args],
      cwd,
      env: { ...this.options.env, ...relation?.env, ...bridge?.env },
      processGroup: true,
    });
    void client.exited.then(prompts.remove, prompts.remove);
    const proc = new SessionProcess(sessionId, cwd, client, sessionArgs[0] === "--session-id", relation?.kind, relation?.workflow);
    proc.bridge = bridge;
    this.track(proc);
    try {
      await waitStarted(proc, this.options.startTimeoutMs ?? 30_000);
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

  private track(proc: SessionProcess): void {
    const { client } = proc;
    this.procs.set(proc.sessionId, proc);
    if (proc.sessionId !== CONTROL_ID) this.lifecycles.started(proc.sessionId);
    observeForDebug(proc);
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
      proc.bridge?.dispose();
      // The group may outlive pi when a tool left a command behind.
      client.kill("SIGKILL");
      if (this.procs.get(proc.sessionId) === proc) this.procs.delete(proc.sessionId);
      this.lifecycles.closed(proc.sessionId);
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
    // A remote session out of reach is not stopped: the stop would wait for the PC.
    if (proc.remote && !proc.remote.connected) return this.touch(proc);
    // Our flags come from events; ask pi too, in case an extension command is working.
    const state = await getState(proc.client, { timeoutMs: 5_000 }).catch(() => undefined);
    if (proc.busy || state?.isStreaming || state?.isCompacting) {
      this.touch(proc);
      return;
    }
    await this.close(proc.sessionId);
  }

  /** At the limit, stops the least recently used idle session; refuses when all are busy. `starting`, the one starting now, does not count. */
  private async makeRoom(starting: string): Promise<void> {
    // Remote sessions run on their PC: its runner keeps its own limit.
    const sessions = [...this.procs.values()].filter((p) => p.sessionId !== CONTROL_ID && !p.closing && !p.remote);
    const startingSessions = [...this.starting.keys()].filter((id) => id !== CONTROL_ID && id !== starting).length;
    if (sessions.length + startingSessions < this.options.maxProcesses) return;
    const idle = sessions.filter((p) => !p.busy).sort((a, b) => a.lastActivityAt - b.lastActivityAt)[0];
    if (!idle) throw new ProcessError("Too many sessions are busy. Stop one or wait until one finishes.");
    await this.close(idle.sessionId);
  }
}
