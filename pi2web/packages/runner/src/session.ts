// One session on the remote PC: its pi, its bridge (permission gate, sandbox
// grants from the runner's settings, the sandbox required when the device's sandbox is on) and its
// numbered stream to the orchestrator. pi keeps running while the connection
// is down (PLAN §7.9); what it writes waits in the stream and goes out after
// the reconnect. The session ends when pi exits and the orchestrator has
// acknowledged the `exit` frame.
import { ENV_SANDBOX, MODEL_EVENT, TO_BRIDGE, TO_SERVER, type SandboxGrants } from "@pi2web/bridge";
import type { BridgeHost, BridgeLink } from "@pi2web/bridge/host";
import { DIALOG_METHODS } from "@pi2web/pi-rpc";
import type { Dropped, Exit, MethodParams, MethodResult, ModelOffer, RpcMessage, RunnerStatus, SessionMethod } from "@pi2web/remote-protocol";
import { ReliableStream, type AuditLog, type Link } from "@pi2web/remote-tls";
import { z } from "zod";
import { ACTING_COMMANDS, refuseCommand } from "./commands.ts";
import { answerSessionMethod } from "./session-methods.ts";
import type { RunnerGate } from "./gate.ts";
import type { ModelCalls } from "./model-calls.ts";
import { PiProcess, type PiOutput, type PiRecord } from "./pi-process.ts";

type SessionState = RunnerStatus["sessions"][number]["state"];
type Out = RpcMessage | Dropped | Exit;

export interface SessionOptions {
  id: string;
  cwd: string;
  /** pi's session arguments: `--session-id <id>` (new) or `--session <file>` (resume). */
  sessionArgs: readonly string[];
  piPath: string;
  env: NodeJS.ProcessEnv;
  bridges: BridgeHost;
  gate: RunnerGate;
  audit: AuditLog;
  /** The device's sandbox is on: pi's bridge requires it for every session. */
  sandbox: boolean;
  /** At every sandbox setup: the runner's grant list (settings.ts) and its own folders to hide (keys, audit). */
  sandboxGrants(): SandboxGrants;
  /** The orchestrator's models, when the device uses them (T12.6); the session's pi registers them. */
  models?: ModelOffer;
  modelCalls: ModelCalls;
  onChange(): void;
  /** pi exited and the orchestrator has everything. */
  onDone(): void;
}

export class SessionStartError extends Error {
  override name = "SessionStartError";
}

export class RunnerSession {
  readonly id: string;
  readonly cwd: string;
  readonly stream: ReliableStream<Out>;
  readonly pi: PiProcess;
  readonly bridge: BridgeLink | undefined;
  private readonly options: SessionOptions;
  private ready = false;
  private failStart: ((error: Error) => void) | undefined;
  private exitSeq: number | undefined;
  private lastState: SessionState = "starting";

  constructor(options: SessionOptions) {
    this.options = options;
    this.id = options.id;
    this.cwd = options.cwd;
    this.stream = new ReliableStream<Out>({
      onFrame: (message) => this.fromOrchestrator(message),
      resyncMessage: (next) => ({ type: "resync", next }),
    });
    this.bridge = options.bridges.issue();
    const me = { id: this.id, cwd: this.cwd };
    this.bridge?.handle(TO_SERVER.permissionCheck, (params) => options.gate.check(me, params));
    this.bridge?.handle(TO_SERVER.permissionSettled, (params) => options.gate.settled(me, params));
    this.bridge?.handle(TO_SERVER.sandboxFolders, () => options.sandboxGrants());
    const bridge = this.bridge;
    const calls = options.modelCalls.session({ event: (id, event) => bridge?.notify(MODEL_EVENT, { id, event }) ?? false });
    this.bridge?.handle(TO_SERVER.modelOffer, () => options.models ?? { providers: [] });
    this.bridge?.handle(TO_SERVER.modelContext, calls.context);
    this.bridge?.handle(TO_SERVER.modelCall, calls.call);
    this.bridge?.handle(TO_SERVER.modelCancel, calls.cancel);
    this.pi = new PiProcess({
      command: options.piPath,
      args: [...(this.bridge?.args ?? []), ...options.sessionArgs],
      cwd: options.cwd,
      env: { ...options.env, ...this.bridge?.env, ...(options.sandbox ? { [ENV_SANDBOX]: "required" } : {}) },
      onOutput: (output) => this.fromPi(output),
    });
    void this.pi.exited.then(({ code, signal }) => {
      this.bridge?.dispose();
      options.gate.forget(this.id);
      this.failStart?.(new SessionStartError(lastLine(this.pi.stderrTail) ?? "pi exited while the session started."));
      this.exitSeq = this.stream.append({ type: "exit", code, signal });
      options.audit.record("session.exited", { sessionId: this.id, code, signal });
      this.changed();
    });
  }

  /** The grant list changed here (`pi2web-runner sandbox …`): a sandbox that is on sets up again with it. */
  refreshSandbox(): void {
    if (this.bridge?.connected) void this.bridge.request(TO_BRIDGE.sandboxRefresh, undefined, z.unknown(), 20_000).catch(() => undefined);
  }

  /** Resolves once pi answered its first command; then the model and tools are set as asked. */
  async start(choice: { provider?: string; modelId?: string; thinkingLevel?: string; toolNames?: string[] }): Promise<void> {
    const failed = new Promise<never>((_, reject) => (this.failStart = reject));
    try {
      await Promise.race([this.pi.request({ type: "get_state" }), failed]);
      if (choice.provider && choice.modelId) await this.pi.request({ type: "set_model", provider: choice.provider, modelId: choice.modelId });
      if (choice.thinkingLevel) await this.pi.request({ type: "set_thinking_level", level: choice.thinkingLevel });
      if (choice.toolNames && this.bridge && (await this.bridge.waitConnected(5_000))) {
        await this.bridge.request(TO_BRIDGE.toolsSet, { toolNames: choice.toolNames }, z.unknown());
      }
    } catch (error) {
      await this.pi.stop(1_000);
      throw error instanceof SessionStartError ? error : new SessionStartError(error instanceof Error ? error.message.slice(0, 300) : "pi could not start the session.");
    } finally {
      this.failStart = undefined;
    }
    this.ready = true;
    this.changed();
  }

  get state(): SessionState {
    if (!this.pi.alive) return "exited";
    if (!this.ready) return "starting";
    if (this.pi.dialogs.size > 0) return "awaiting_input";
    return this.pi.running ? "running" : "idle";
  }

  get done(): boolean {
    return this.exitSeq !== undefined && this.stream.acknowledged >= this.exitSeq;
  }

  status(): RunnerStatus["sessions"][number] {
    return { sessionId: this.id, cwd: this.cwd, state: this.state, sent: this.stream.sent };
  }

  attach(link: Link<{ type: string }>, received: number): void {
    this.stream.attach(link, received);
    this.checkDone();
  }

  /** A message on the session channel; false when it is not part of the stream. */
  receive(message: { type: string; seq?: number }): boolean {
    const handled = this.stream.receive(message);
    if (message.type === "ack") this.checkDone();
    return handled;
  }

  stop(): Promise<void> {
    return this.pi.stop();
  }

  /** A control method on this session, answered by its bridge (session-methods.ts). */
  /** `file`: where pi keeps this session's file on the PC, once written. */
  bridgeMethod<M extends SessionMethod>(method: M, params: MethodParams<M>, file: () => Promise<string | undefined>): Promise<MethodResult<M>> {
    return answerSessionMethod({ bridge: this.bridge, file }, method, params);
  }

  private fromPi(output: PiOutput): void {
    if (output.kind === "dropped") {
      this.stream.append({ type: "dropped", bytes: output.bytes });
      return;
    }
    const record = output.record;
    if (!this.ready && record.type === "extension_ui_request" && DIALOG_METHODS.has(String(record.method)) && typeof record.timeout !== "number") {
      this.failStart?.(new SessionStartError("An extension asks a question while the session starts; pi cannot get that answer over RPC."));
    }
    this.stream.append({ type: "rpc", frame: record });
    this.changed();
  }

  private fromOrchestrator(message: { type: string; seq: number }): void {
    if (message.type !== "rpc") return;
    const frame = (message as unknown as RpcMessage).frame as PiRecord;
    const refused = refuseCommand(frame);
    if (refused || !this.pi.alive) {
      const id = typeof frame.id === "string" ? { id: frame.id } : {};
      this.stream.append({ type: "rpc", frame: { type: "response", ...id, command: frame.type, success: false, error: refused ?? "pi has exited." } });
      if (refused) this.options.audit.record("session.refused", { sessionId: this.id, command: frame.type.slice(0, 64) });
      return;
    }
    if (ACTING_COMMANDS.has(frame.type)) this.options.audit.record("session.command", { sessionId: this.id, command: frame.type });
    if (frame.type === "extension_ui_response" && typeof frame.id === "string") this.pi.answered(frame.id);
    void this.pi.write(frame);
    this.changed();
  }

  private changed(): void {
    const state = this.state;
    if (state !== this.lastState) {
      this.lastState = state;
      this.options.onChange();
    }
    this.checkDone();
  }

  private checkDone(): void {
    if (this.done) this.options.onDone();
  }
}

function lastLine(text: string): string | undefined {
  return text.trim().split("\n").pop()?.slice(0, 300) || undefined;
}
