// The runner service (PLAN §7.3, §7.9): one control channel to the paired orchestrator, one
// channel per session, reconnecting with a backoff capped at a minute, only to the pinned address
// and key. A dropped connection stops nothing: pi works on, dialogs and asked tool calls wait, and
// after the reconnect each session resends what the orchestrator has not acknowledged. `pause`
// disconnects and stays away until `resume`; `unpair` stops the sessions and forgets the
// orchestrator. Both are the remote PC's alone.
import { BridgeHost } from "@pi2web/bridge/host";
import { CHANNELS, type ControlToRunner, type RunnerStatus } from "@pi2web/remote-protocol";
import { Link, RunnerIdentity, type LinkTiming } from "@pi2web/remote-tls";
import { sessionsDir } from "@pi2web/session-files";
import { ChannelRefused, Waiters, openChannel } from "./channel.ts";
import { ControlAnswers } from "./control.ts";
import { Workspace } from "./workspace.ts";
import { WorkspaceWriter } from "./workspace-write.ts";
import { RunnerGate } from "./gate.ts";
import { PcModels } from "./pc-models.ts";
import { RunnerSessions } from "./runner-sessions.ts";
import { ModelCalls } from "./model-calls.ts";
import { Maintenance } from "./maintenance.ts";
import { SelfUpdate, type Installation } from "./install.ts";
import { receiveTransfer } from "./transfer.ts";
import { protectedFolders } from "./protected.ts";
import { agentDir, readSettings, updateSettings, type RunnerSettings } from "./settings.ts";

export interface RunnerLog {
  info(message: string): void;
  warn(message: string): void;
}

export interface RunnerOptions {
  dir: string;
  software: string;
  /** The system pi, and its version for the hello; undefined when missing. */
  piPath: string | undefined;
  piVersion: string | null;
  /** Looks for pi again after an update (cli.ts: `checkPi`); without it the first answer stays. */
  findPi?(): Promise<{ path: string | undefined; version: string | null }>;
  /** The installed copy this runner runs from (install.ts), and whether a service starts it again. */
  install?: Installation;
  service?: boolean;
  /** Ends the process (an update, a failed trial); the service starts it again. */
  exit?(code: number): void;
  /** The environment pi runs with, already cleaned of the runner's own variables. */
  env: NodeJS.ProcessEnv;
  log: RunnerLog;
  backoff?: { baseMs: number; capMs: number };
  timing?: Partial<LinkTiming>;
}

export type ConnectionState = "unpaired" | "paused" | "connecting" | "connected" | "stopped";

interface Control {
  link: Link<ControlToRunner>;
  pin: string;
  minor: number;
}

export class Runner {
  readonly identity: RunnerIdentity;
  private readonly options: RunnerOptions;
  private readonly gate: RunnerGate;
  private readonly answers: ControlAnswers;
  private readonly sessions: RunnerSessions;
  private bridges: BridgeHost | undefined;
  private control: Control | undefined;
  private wakeUp: (() => void) | undefined;
  private statusTimer: NodeJS.Timeout | undefined;
  private looping: Promise<void> | undefined;
  private lastProblem: string | undefined;
  private readonly connected = new Waiters();
  private readonly modelCalls: ModelCalls;
  private readonly updates: SelfUpdate;
  private readonly models: PcModels;
  private readonly writer: WorkspaceWriter;
  private pi: { path: string | undefined; version: string | null };
  connection: ConnectionState = "connecting";

  constructor(options: RunnerOptions) {
    this.options = options;
    this.pi = { path: options.piPath, version: options.piVersion };
    this.identity = new RunnerIdentity(options.dir);
    this.updates = new SelfUpdate({
      install: options.install,
      service: options.service ?? false,
      audit: this.identity.audit,
      log: options.log,
      ...(options.exit ? { exit: options.exit } : {}),
    });
    this.gate = new RunnerGate(options.dir, this.identity.audit, () => this.settings().approvals);
    this.models = new PcModels({ piPath: () => this.pi.path, env: options.env });
    this.writer = new WorkspaceWriter({ folders: () => this.settings().folders, protectedFolders: () => protectedFolders({ ...options, installHome: options.install?.home }), audit: this.identity.audit });
    this.answers = new ControlAnswers({
      identity: this.identity,
      settings: () => this.settings(),
      status: (minor) => this.status(minor),
      workspace: new Workspace({ folders: () => this.settings().folders, sessionsDir: () => this.sessionsDir(), protectedFolders: () => protectedFolders({ ...options, installHome: options.install?.home }) }),
      writer: this.writer,
      maintenance: new Maintenance({
        dir: options.dir,
        settings: () => this.settings(),
        piPath: () => this.pi.path,
        env: options.env,
        audit: this.identity.audit,
        receive: async (transferId, expected) =>
          receiveTransfer(await openChannel(this.identity, { kind: "transfer", transferId }, this.software()), expected, options.timing ?? {}),
        workingSessions: () => this.sessions.workingCount(),
        stopIdleSessions: () => this.sessions.stopIdle(),
        installation: () => options.install,
        service: options.service ?? false,
        refreshPi: () => this.refreshPi(),
      }),
      sessionsDir: () => this.sessionsDir(),
      liveSession: (id) => this.sessions.live(id),
      endingSession: (id) => this.sessions.ending(id),
      liveSessionCount: () => this.sessions.liveCount(),
      startSession: (spec) => this.sessions.start(spec),
      stopSession: (id) => this.sessions.stop(id),
      sessionMethod: (method, params) => this.sessions.method(method, params),
      models: () => this.models.list(),
    });
    this.modelCalls = new ModelCalls({
      open: (callId) => openChannel(this.identity, { kind: "model", callId }, this.software()),
      connected: (signal) => (this.control?.link.open ? Promise.resolve() : this.connected.wait(signal)),
      ...(options.timing ? { timing: options.timing } : {}),
    });
    this.sessions = new RunnerSessions({
      identity: this.identity,
      gate: this.gate,
      modelCalls: this.modelCalls,
      env: options.env,
      hidden: [options.dir, ...(options.install ? [options.install.home] : [])],
      ...(options.timing ? { timing: options.timing } : {}),
      settings: () => this.settings(),
      piPath: () => this.pi.path,
      bridges: () => this.bridges,
      controlOpen: () => this.control?.link.open === true,
      software: () => this.software(),
      changed: () => this.statusChanged(),
      sessionsDir: () => this.sessionsDir(),
    });
  }

  settings = (): RunnerSettings => readSettings(this.options.dir);

  start(): void {
    if (!this.looping) this.updates.start();
    this.bridges ??= new BridgeHost({ log: this.options.log });
    this.looping ??= this.loop();
    this.identity.audit.record("runner.started", { software: this.options.software });
    void this.gate.pruneAllowances(this.sessionsDir());
  }

  private sessionsDir(): Promise<string> {
    return sessionsDir({ home: this.options.env.HOME ?? "/", piAgentDir: agentDir(this.options.env), piSessionDir: this.options.env.PI_CODING_AGENT_SESSION_DIR });
  }

  /** `minor`: the control connection's; the rights go only to an orchestrator that knows them (1.2). */
  status(minor = 0): RunnerStatus {
    const settings = this.settings();
    return {
      software: this.options.software,
      pi: this.pi.version,
      platform: process.platform === "darwin" ? "darwin" : "linux",
      folders: settings.folders,
      sessions: this.sessions.statuses(),
      ...(minor >= 2 ? { rights: { sandbox: settings.sandbox, approvals: settings.approvals, maintenance: settings.maintenance } } : {}),
      ...(minor >= 4 ? { install: this.updates.status() } : {}),
    };
  }

  /** For `pi2web-runner status` on the remote PC. */
  localStatus() {
    const pairing = this.identity.pairing;
    const settings = this.settings();
    return {
      connection: this.connection,
      problem: this.lastProblem ?? null,
      orchestrator: pairing ? { deviceId: pairing.deviceId, name: pairing.name, addresses: pairing.addresses.map((a) => `${a.host}:${a.port}`) } : null,
      folders: settings.folders,
      sandbox: settings.sandbox,
      approvals: settings.approvals,
      maintenance: settings.maintenance,
      sessions: this.status().sessions,
    };
  }

  private async loop(): Promise<void> {
    for (let attempt = 0; this.connection !== "stopped"; ) {
      if (!this.identity.pairing || this.settings().paused) {
        this.connection = this.identity.pairing ? "paused" : "unpaired";
        // Nothing to reach: a version on trial has started well enough.
        this.updates.confirm();
        await this.sleep(undefined);
        continue;
      }
      this.connection = "connecting";
      try {
        const closed = await this.connectControl();
        attempt = 0;
        this.problem(undefined);
        await closed;
      } catch (error) {
        this.problem(error instanceof Error ? error.message : "The orchestrator cannot be reached.");
        if (error instanceof ChannelRefused && error.reason === "version") attempt = 32;
      }
      if ((this.connection as ConnectionState) === "stopped") return;
      const { baseMs, capMs } = this.options.backoff ?? { baseMs: 1_000, capMs: 60_000 };
      await this.sleep(Math.min(capMs, baseMs * 2 ** Math.min(attempt++, 16)) * (0.5 + Math.random() / 2));
    }
  }

  private problem(message: string | undefined): void {
    if (message && message !== this.lastProblem) this.options.log.warn(message);
    this.lastProblem = message;
  }

  /** Waits `ms` (undefined: until woken); `pause`, `resume`, `unpair` and `close` wake it. */
  private sleep(ms: number | undefined): Promise<void> {
    return new Promise((resolve) => {
      const timer = ms === undefined ? undefined : setTimeout(done, ms);
      this.wakeUp = done;
      function done() {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  private wake(): void {
    const wake = this.wakeUp;
    this.wakeUp = undefined;
    wake?.();
  }

  private software() {
    return { software: this.options.software, pi: this.pi.version };
  }

  /** After a maintenance order: pi may be new; the orchestrator learns its version from the status. */
  private async refreshPi(): Promise<void> {
    if (!this.options.findPi) return;
    this.pi = await this.options.findPi();
    this.statusChanged();
  }

  /** Opens the control channel; resolves with a promise that settles when it closes. */
  private async connectControl(): Promise<Promise<void>> {
    const opened = await openChannel(this.identity, { kind: "control" }, this.software());
    let closed!: () => void;
    const whenClosed = new Promise<void>((resolve) => (closed = resolve));
    const link: Link<ControlToRunner> = new Link(opened.framed, {
      schema: CHANNELS.control.toRunner,
      timing: this.options.timing ?? {},
      onMessage: (message) => {
        if (message.type !== "request") return;
        const connection = { socket: link.socket, pin: opened.pin, minor: opened.welcome.minor };
        void this.answers.answer(message, connection).then((response) => {
          this.control?.link.send(response);
          // update-runner.sh staged a new version: start again once the answer is out.
          if (response.ok && message.method === "maintenance.run" && (response.result as { restart?: boolean }).restart) {
            this.updates.restart(() => this.close());
          }
        });
      },
      onClose: (bye) => {
        if (this.control?.link === link) this.control = undefined;
        if (this.connection === "connected") this.connection = "connecting";
        if (bye?.reason === "revoked") this.problem("The orchestrator revoked this device; pair it again with a new invitation.");
        this.identity.audit.record("connection.closed", { reason: bye?.reason ?? null });
        closed();
      },
    });
    this.control = { link, pin: opened.pin, minor: opened.welcome.minor };
    this.connection = "connected";
    this.identity.audit.record("connection.opened");
    this.updates.confirm();
    link.send({ type: "status", status: this.status(opened.welcome.minor) });
    this.sessions.reopenAll();
    this.connected.release();
    return whenClosed;
  }

  /** Sends the status soon; also after a local change of the settings (folders, remote maintenance). */
  statusChanged(): void {
    this.statusTimer ??= setTimeout(() => {
      this.statusTimer = undefined;
      if (this.control) this.control.link.send({ type: "status", status: this.status(this.control.minor) });
    }, 50);
  }

  /** A local change of the settings (cli.ts): the orchestrator hears the rights, each sandbox sets up again. */
  settingsChanged(): void {
    this.sessions.refreshSandbox();
    this.statusChanged();
  }

  /** Disconnects at once and stays away until `resume`; sessions keep running (PLAN §7.4.6, §7.9). */
  pause(): void {
    updateSettings(this.options.dir, (s) => ({ ...s, paused: true }));
    this.identity.audit.record("runner.paused");
    this.closeLinks("pause");
    this.wake();
  }

  resume(): void {
    updateSettings(this.options.dir, (s) => ({ ...s, paused: false }));
    this.identity.audit.record("runner.resumed");
    this.wake();
  }

  /** Stops every session, says goodbye and forgets the orchestrator: key, certificate, pins. */
  async unpair(): Promise<boolean> {
    await this.sessions.stopAll();
    this.closeLinks("unpair");
    this.sessions.clear();
    const was = this.identity.unpair();
    this.wake();
    return was;
  }

  private closeLinks(reason: "pause" | "unpair" | "shutdown"): void {
    const sessionLinks = this.sessions.links();
    this.control?.link.close(reason);
    this.control = undefined;
    for (const link of sessionLinks) link.close(reason);
  }

  async close(): Promise<void> {
    if (this.connection === "stopped") return;
    this.closeLinks("shutdown");
    this.connection = "stopped";
    this.updates.stop();
    this.wake();
    clearTimeout(this.statusTimer);
    this.modelCalls.close();
    this.writer.close();
    await this.sessions.stopAll();
    await this.looping;
    await this.bridges?.close();
    this.identity.audit.record("runner.stopped");
  }
}
