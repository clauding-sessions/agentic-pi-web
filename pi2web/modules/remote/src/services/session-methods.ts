// What the orchestrator asks of one running remote session besides pi's own
// commands (protocol 1.5): its title (T12.8/1), its tools and its sandbox
// (T12.4/5), fork, clone and navigate_tree (T12.4/6). Each goes over the device's control channel to the session's
// bridge on the PC, which applies the PC's rules; a refusal there is a 409
// with its text. A runner before 1.5 can do none of it, except that its
// sandbox reads as what the PC requires.
import { ProcessError, type BridgeActionChannel, type RemoteSandbox, type RemoteTool } from "@pi2web/server";
import { parseRemoteSessionId, remoteSessionId } from "@pi2web/shared/remote-ids";
import { TITLE_MESSAGE_CHARS, type MethodParams, type MethodResult, type SessionMethod } from "@pi2web/remote-protocol";
import type { RemoteConnections } from "./connections.ts";
import { RemoteRequestError } from "./device-control.ts";

/** The PC's title run has 100 s; the rest is the network. */
const TITLE_TIMEOUT_MS = 110_000;
/** The first sandbox start on the PC runs a probe (20 s there). */
const SANDBOX_TIMEOUT_MS = 30_000;
const TOOLS_TIMEOUT_MS = 15_000;
/** The PC's copy has 60 s. */
const COPY_TIMEOUT_MS = 75_000;
const ACTION_TIMEOUT_MS = 15_000;

export class RemoteSessionMethods {
  private readonly connections: RemoteConnections;
  private readonly device: (deviceId: string) => string;

  /** `device` names a paired device or throws. */
  constructor(connections: RemoteConnections, device: (deviceId: string) => string) {
    this.connections = connections;
    this.device = device;
  }

  async title(sessionId: string, firstMessage: string): Promise<string | undefined> {
    const { title } = await this.call(sessionId, "session.title", { message: firstMessage.slice(0, TITLE_MESSAGE_CHARS) }, TITLE_TIMEOUT_MS);
    return title ?? undefined;
  }

  async tools(sessionId: string): Promise<RemoteTool[]> {
    return (await this.call(sessionId, "session.tools.get", {}, TOOLS_TIMEOUT_MS)).tools;
  }

  async setTools(sessionId: string, toolNames: readonly string[] | undefined): Promise<void> {
    await this.call(sessionId, "session.tools.set", toolNames === undefined ? {} : { toolNames: [...toolNames] }, TOOLS_TIMEOUT_MS);
  }

  async sandbox(sessionId: string): Promise<RemoteSandbox> {
    const parsed = this.parse(sessionId);
    const control = this.connections.control(parsed.deviceId);
    if (control.online && control.minor < 5) {
      // A sandbox the PC requires lets the network through unless a session chose otherwise (packages/bridge SessionSandbox).
      const required = control.status?.rights?.sandbox ?? true;
      return { enabled: required, network: true, state: required ? "on" : "off", reason: "Set on the remote PC." };
    }
    return this.call(sessionId, "session.sandbox.get", {}, SANDBOX_TIMEOUT_MS);
  }

  setSandbox(sessionId: string, choice: { enabled: boolean; network: boolean }): Promise<RemoteSandbox> {
    return this.call(sessionId, "session.sandbox.set", { enabled: choice.enabled, network: choice.network }, SANDBOX_TIMEOUT_MS);
  }

  /** The copy is a session of the same PC, beside the original: its id here is in that PC's namespace. */
  async copy(sessionId: string, request: { position: "at" | "before"; entryId: string | null }): Promise<{ sessionId: string; text?: string }> {
    const { deviceId } = this.parse(sessionId);
    const copy = await this.call(sessionId, "session.copy", request, COPY_TIMEOUT_MS);
    const id = remoteSessionId(deviceId, copy.sessionId);
    if (!id) throw new ProcessError("The remote PC reported a session id this orchestrator cannot use.", 500);
    return { sessionId: id, ...(copy.text !== undefined ? { text: copy.text } : {}) };
  }

  actions(sessionId: string): BridgeActionChannel {
    return {
      prepare: async (action) => (await this.call(sessionId, "session.action.prepare", { action }, ACTION_TIMEOUT_MS)).token,
      outcome: (token) => this.call(sessionId, "session.action.outcome", { token }, ACTION_TIMEOUT_MS),
    };
  }

  private parse(sessionId: string) {
    const parsed = parseRemoteSessionId(sessionId);
    if (!parsed) throw new ProcessError("Invalid session id.", 400);
    return parsed;
  }

  private async call<M extends SessionMethod>(sessionId: string, method: M, params: Omit<MethodParams<M>, "sessionId">, timeoutMs: number): Promise<MethodResult<M>> {
    const parsed = this.parse(sessionId);
    const name = this.device(parsed.deviceId);
    const control = this.connections.control(parsed.deviceId);
    if (!control.online) throw new ProcessError(`${name} is not connected.`, 409);
    if (control.minor < 5) throw new ProcessError(`Update the runner on ${name}: this version cannot do that yet.`, 409);
    try {
      return await control.request(method, { ...params, sessionId: parsed.sessionId } as MethodParams<M>, timeoutMs);
    } catch (error) {
      if (error instanceof RemoteRequestError) throw new ProcessError(error.message, 409);
      throw error;
    }
  }
}
