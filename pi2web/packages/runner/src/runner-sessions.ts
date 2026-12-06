// The runner's sessions (PLAN §7.3): each pi process with its numbered stream,
// started and stopped on the orchestrator's order, and its session channel,
// opened while the control channel is up and reopened when it drops.
import type { BridgeHost } from "@pi2web/bridge/host";
import { CHANNELS, type MethodParams, type MethodResult, type RunnerStatus, type SessionMethod, type SessionToRunner } from "@pi2web/remote-protocol";
import { Link, type LinkTiming, type RunnerIdentity } from "@pi2web/remote-tls";
import { findSessionFile } from "@pi2web/session-files";
import { ChannelRefused, openChannel, type ChannelSoftware } from "./channel.ts";
import { RequestError } from "./control-error.ts";
import type { RunnerGate } from "./gate.ts";
import type { ModelCalls } from "./model-calls.ts";
import { RunnerSession, SessionStartError } from "./session.ts";
import { sandboxGrants, type RunnerSettings } from "./settings.ts";

export interface SessionStartSpec {
  id: string;
  cwd: string;
  sessionArgs: string[];
  params: MethodParams<"session.start">;
}

export interface RunnerSessionsHost {
  identity: RunnerIdentity;
  gate: RunnerGate;
  modelCalls: ModelCalls;
  env: NodeJS.ProcessEnv;
  /** Folders the sandbox hides besides the usual: the runner's own and its installation. */
  hidden: string[];
  timing?: Partial<LinkTiming>;
  settings(): RunnerSettings;
  piPath(): string | undefined;
  bridges(): BridgeHost | undefined;
  controlOpen(): boolean;
  software(): ChannelSoftware;
  changed(): void;
  /** pi's session folder on the PC. */
  sessionsDir(): Promise<string>;
}

export class RunnerSessions {
  private readonly host: RunnerSessionsHost;
  private readonly sessions = new Map<string, RunnerSession>();
  private readonly opening = new Set<string>();

  constructor(host: RunnerSessionsHost) {
    this.host = host;
  }

  /** The session while its pi runs. */
  live(id: string): RunnerSession | undefined {
    const session = this.sessions.get(id);
    return session?.pi.alive ? session : undefined;
  }

  /** pi ended, the orchestrator has not yet taken the end. */
  ending(id: string): boolean {
    return this.sessions.get(id)?.pi.alive === false;
  }

  liveCount(): number {
    return this.all().filter((s) => s.pi.alive).length;
  }

  /** Sessions in a run, starting or waiting for an answer. */
  workingCount(): number {
    return this.all().filter((s) => s.pi.alive && s.state !== "idle").length;
  }

  async stopIdle(): Promise<void> {
    await Promise.all(this.all().filter((s) => s.pi.alive && s.state === "idle").map((s) => this.stop(s.id)));
  }

  statuses(): RunnerStatus["sessions"] {
    return this.all().map((s) => s.status());
  }

  refreshSandbox(): void {
    for (const session of this.all()) session.refreshSandbox();
  }

  links(): Link<SessionToRunner>[] {
    return this.all().flatMap((s) => (s.stream.link ? [s.stream.link as Link<SessionToRunner>] : []));
  }

  /** After the control channel came up: every session's channel. */
  reopenAll(): void {
    for (const session of this.all()) void this.open(session);
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.all().map((s) => s.stop()));
  }

  clear(): void {
    this.sessions.clear();
  }

  async start(spec: SessionStartSpec): Promise<void> {
    const { host } = this;
    const piPath = host.piPath();
    const bridges = host.bridges();
    if (!piPath || !bridges) throw new RequestError("failed", "pi is not installed on the remote PC.");
    const settings = host.settings();
    const session = new RunnerSession({
      id: spec.id,
      cwd: spec.cwd,
      sessionArgs: spec.sessionArgs,
      piPath,
      env: host.env,
      bridges,
      gate: host.gate,
      audit: host.identity.audit,
      sandbox: settings.sandbox,
      sandboxGrants: () => ({ ...sandboxGrants(host.settings()), hidden: host.hidden }),
      ...(spec.params.models ? { models: spec.params.models } : {}),
      modelCalls: host.modelCalls,
      onChange: () => host.changed(),
      onDone: () => this.done(session),
    });
    this.sessions.set(spec.id, session);
    const { cwd: _cwd, sessionId: _id, models: _models, ...choice } = spec.params;
    try {
      await session.start(choice);
    } catch (error) {
      this.sessions.delete(spec.id);
      host.identity.audit.record("session.failed", { sessionId: spec.id });
      throw new RequestError("failed", error instanceof SessionStartError ? error.message : "pi could not start the session.");
    }
    host.identity.audit.record("session.started", { sessionId: spec.id, cwd: spec.cwd, resumed: spec.sessionArgs[0] === "--session", sandbox: settings.sandbox, approvals: settings.approvals, models: spec.params.models ? "orchestrator" : "own" });
    host.changed();
    void this.open(session);
  }

  /** A method on one running session, answered by its pi through the bridge (protocol 1.5). */
  async method<M extends SessionMethod>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    const session = this.live(params.sessionId);
    if (!session) throw new RequestError("not_found", "No such session runs on the remote PC.");
    // Changes to a session's sandbox or tools, and copies, are the PC owner's to read later.
    if (method === "session.sandbox.set") {
      const { enabled, network } = params as MethodParams<"session.sandbox.set">;
      this.host.identity.audit.record("session.sandbox", { sessionId: params.sessionId, enabled, network });
    } else if (method === "session.tools.set") {
      const { toolNames } = params as MethodParams<"session.tools.set">;
      this.host.identity.audit.record("session.tools", { sessionId: params.sessionId, tools: toolNames ? toolNames.join(",").slice(0, 500) : "default" });
    } else if (method === "session.copy") {
      this.host.identity.audit.record("session.copy", { sessionId: params.sessionId, position: (params as MethodParams<"session.copy">).position });
    }
    return session.bridgeMethod(method, params, async () => (await findSessionFile(await this.host.sessionsDir(), params.sessionId))?.path);
  }

  async stop(id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session?.pi.alive) return false;
    this.host.identity.audit.record("session.stop", { sessionId: id });
    await session.stop();
    return true;
  }

  private all(): RunnerSession[] {
    return [...this.sessions.values()];
  }

  private done(session: RunnerSession): void {
    if (this.sessions.get(session.id) !== session) return;
    this.sessions.delete(session.id);
    this.host.changed();
  }

  /** The session's channel, opened while the control channel is up and reopened when it drops. */
  private async open(session: RunnerSession): Promise<void> {
    if (this.opening.has(session.id)) return;
    this.opening.add(session.id);
    try {
      while (this.host.controlOpen() && !session.done && !session.stream.connected && this.sessions.get(session.id) === session) {
        try {
          const opened = await openChannel(this.host.identity, { kind: "session", sessionId: session.id, received: session.stream.received }, this.host.software());
          const link: Link<SessionToRunner> = new Link(opened.framed, {
            schema: CHANNELS.session.toRunner,
            timing: this.host.timing ?? {},
            onMessage: (message) => void session.receive(message),
            onClose: () => {
              session.stream.detach(link);
              if (!session.done) setTimeout(() => void this.open(session), 1_000).unref();
            },
          });
          if (opened.welcome.kind !== "session") throw new ChannelRefused("protocol_error", "Unexpected welcome.");
          try {
            session.attach(link, opened.welcome.received);
          } catch (error) {
            link.close("protocol_error", error instanceof Error ? error.message : undefined);
          }
          return;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 1_000).unref());
        }
      }
    } finally {
      this.opening.delete(session.id);
    }
  }
}
