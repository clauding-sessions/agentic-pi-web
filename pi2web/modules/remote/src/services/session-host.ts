// Remote sessions in the process manager (T12.4): a session on a paired PC
// opens here as a SessionProcess whose client reaches that PC's pi. New
// sessions start in one of the PC's allowed folders (`session.start`), a
// session of the PC's list resumes in its folder, and a run the runner still
// has (the orchestrator restarted) is taken over with the records its stream
// holds, on its own as soon as its channel is back, so a run that ends while
// nobody watches still notifies.
import { RpcClient } from "@pi2web/pi-rpc";
import { ProcessError, type BridgeActionChannel, type ProcessManager, type RemoteOpenTarget, type RemoteOpened, type RemotePcModels, type RemoteSandbox, type RemoteSearchResult, type RemoteSessionHost, type RemoteSessionInfo, type RemoteSessionRow, type RemoteTool } from "@pi2web/server";
import { isRemotePath, isRemoteSessionId, parseRemotePath, parseRemoteSessionId, remotePath, remoteSessionId } from "@pi2web/shared/remote-ids";
import type { ModelOffer } from "@pi2web/remote-protocol";
import type { RemoteConnections } from "./connections.ts";
import { RemoteRequestError } from "./device-control.ts";
import type { RemoteReads } from "./remote-reads.ts";
import { pcModelList } from "./pc-model-list.ts";
import { RemoteSessionMethods } from "./session-methods.ts";
import type { RemoteSessionStream } from "./session-stream.ts";
import { RemoteTransport } from "./transport.ts";

/** pi starts within its own 30 s; the rest is the network. */
const START_TIMEOUT_MS = 60_000;
/** A run whose channel came first is taken over after this, unless the start that made it claimed it meanwhile. */
const ADOPT_DELAY_MS = 1_000;
const STATUS_TIMEOUT_MS = 10_000;
/** A resume while the runner still ends the session's last run (`busy`) is tried again this often, this far apart. */
const BUSY_RETRIES = 20;
const BUSY_RETRY_MS = 250;

export interface SessionHostDeps {
  connections: RemoteConnections;
  processes: ProcessManager;
  reads: RemoteReads;
  /** The paired, not revoked device's name. */
  deviceName(deviceId: string): string | undefined;
  /** The orchestrator's models when the device uses them (T12.6), else undefined. */
  models?(deviceId: string): Promise<{ offer: ModelOffer; defaultModel: { provider: string; modelId: string } | undefined } | undefined>;
}

type StartParams = { cwd: string; sessionId?: string; toolNames?: string[]; models?: ModelOffer; provider?: string; modelId?: string };

export class RemoteSessions implements RemoteSessionHost {
  private readonly deps: SessionHostDeps;
  private readonly adopting = new Set<string>();

  private readonly methods: RemoteSessionMethods;

  constructor(deps: SessionHostDeps) {
    this.deps = deps;
    this.methods = new RemoteSessionMethods(deps.connections, (deviceId) => this.device(deviceId));
  }

  ownsSession(sessionId: string): boolean {
    return isRemoteSessionId(sessionId);
  }

  ownsPath(cwd: string): boolean {
    return isRemotePath(cwd);
  }

  rights(sessionId: string): RemoteSessionInfo["rights"] {
    const deviceId = parseRemoteSessionId(sessionId)?.deviceId;
    return deviceId ? this.deviceRights(deviceId) : undefined;
  }

  private deviceRights(deviceId: string): RemoteSessionInfo["rights"] {
    const rights = this.deps.connections.control(deviceId).status?.rights;
    return rights ? { sandbox: rights.sandbox, approvals: rights.approvals } : undefined;
  }

  listSessions(): Promise<RemoteSessionRow[]> {
    return this.deps.reads.list();
  }

  searchSessions(query: string, signal?: AbortSignal): Promise<{ results: RemoteSearchResult[]; truncated: boolean }> {
    return this.deps.reads.search(query, signal);
  }

  readSessionFile(sessionId: string): Promise<string | undefined> {
    return this.deps.reads.sessionFile(sessionId);
  }

  // Title, tools and sandbox of a running session: answered by its pi on the PC (session-methods.ts).
  title(sessionId: string, firstMessage: string): Promise<string | undefined> {
    return this.methods.title(sessionId, firstMessage);
  }

  tools(sessionId: string): Promise<RemoteTool[]> {
    return this.methods.tools(sessionId);
  }

  setTools(sessionId: string, toolNames: readonly string[] | undefined): Promise<void> {
    return this.methods.setTools(sessionId, toolNames);
  }

  sandbox(sessionId: string): Promise<RemoteSandbox> {
    return this.methods.sandbox(sessionId);
  }

  setSandbox(sessionId: string, choice: { enabled: boolean; network: boolean }): Promise<RemoteSandbox> {
    return this.methods.setSandbox(sessionId, choice);
  }

  copy(sessionId: string, request: { position: "at" | "before"; entryId: string | null }): Promise<{ sessionId: string; text?: string }> {
    return this.methods.copy(sessionId, request);
  }

  actions(sessionId: string): BridgeActionChannel {
    return this.methods.actions(sessionId);
  }

  models(cwd: string): Promise<RemotePcModels | undefined> {
    return pcModelList(this.deps, cwd);
  }

  async open(target: RemoteOpenTarget): Promise<RemoteOpened> {
    if (target.sessionId) {
      const parsed = parseRemoteSessionId(target.sessionId);
      if (!parsed) throw new ProcessError("Invalid session id.", 400);
      const name = this.device(parsed.deviceId);
      const live = this.deps.connections.existingSession(parsed.deviceId, parsed.sessionId);
      const control = this.deps.connections.control(parsed.deviceId);
      if (live && !live.exit && !live.gone) {
        const cwd = control.status?.sessions.find((s) => s.sessionId === parsed.sessionId)?.cwd ?? "/";
        return this.opened(parsed.deviceId, name, parsed.sessionId, cwd, live);
      }
      // The runner still has the run, and its channel is not back yet: taken over once it is (adopt).
      // The last status may lag behind a run that just ended here, so the runner's own answer decides.
      const status = control.online ? await control.request("status.get", {}, STATUS_TIMEOUT_MS).catch(() => control.status) : control.status;
      if (status?.sessions.some((s) => s.sessionId === parsed.sessionId && s.state !== "exited")) {
        throw new ProcessError(`${name} is reconnecting this session; try again in a moment.`, 503);
      }
      const cwd = await this.deps.reads.sessionCwd(parsed.deviceId, parsed.sessionId);
      if (!cwd) throw new ProcessError("Session not found", 400);
      return this.start(parsed.deviceId, name, { cwd, sessionId: parsed.sessionId });
    }
    const folder = target.cwd ? parseRemotePath(target.cwd) : undefined;
    if (!folder) throw new ProcessError("Invalid remote folder.", 400);
    const name = this.device(folder.deviceId);
    return this.start(folder.deviceId, name, { cwd: folder.path, ...(target.toolNames ? { toolNames: [...target.toolNames] } : {}) });
  }

  private device(deviceId: string): string {
    const name = this.deps.deviceName(deviceId);
    if (!name) throw new ProcessError("This remote PC is not paired.", 400);
    return name;
  }

  private async start(deviceId: string, name: string, asked: StartParams): Promise<RemoteOpened> {
    const control = this.deps.connections.control(deviceId);
    if (!control.online) throw new ProcessError(`${name} is not connected.`, 503);
    const params = await this.withModels(deviceId, name, asked);
    let started: { sessionId: string } | undefined;
    for (let attempt = 0; !started; attempt++) {
      try {
        started = await control.request("session.start", params, START_TIMEOUT_MS);
      } catch (error) {
        if (!(error instanceof RemoteRequestError)) throw error;
        // The last run's end is on its way here: the runner starts the next one once this side took it.
        if (error.code === "busy" && params.sessionId && attempt < BUSY_RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
          continue;
        }
        // The runner's refusals are short texts meant for the user (a folder not allowed, too many sessions).
        throw new ProcessError(error.code === "timeout" ? `${name} did not start the session in time.` : error.message, error.code === "not_allowed" || error.code === "invalid_params" ? 400 : 503);
      }
    }
    return this.opened(deviceId, name, started.sessionId, params.cwd, this.deps.connections.session(deviceId, started.sessionId));
  }

  /** A device on the orchestrator's models gets the offer, and a new session the default model. */
  private async withModels(deviceId: string, name: string, params: StartParams): Promise<StartParams> {
    const models = await this.deps.models?.(deviceId).catch(() => {
      throw new ProcessError("The orchestrator's models cannot be listed right now.", 503);
    });
    if (!models) return params;
    if (this.deps.connections.control(deviceId).minor < 3) throw new ProcessError(`Update the runner on ${name}: this version cannot use the orchestrator's models.`, 409);
    if (models.offer.providers.length === 0) throw new ProcessError(`The orchestrator has no model with a working login for ${name}.`, 409);
    return { ...params, models: models.offer, ...(!params.sessionId && models.defaultModel ? models.defaultModel : {}) };
  }

  private opened(deviceId: string, deviceName: string, sessionId: string, cwd: string, stream: RemoteSessionStream): RemoteOpened {
    const id = remoteSessionId(deviceId, sessionId);
    if (!id) throw new ProcessError("The remote PC reported a session id this orchestrator cannot use.", 500);
    const control = this.deps.connections.control(deviceId);
    const transport = new RemoteTransport(stream, {
      stop: () =>
        control.request("session.stop", { sessionId }).then(
          () => true,
          (error: unknown) => !(error instanceof RemoteRequestError && error.code === "not_found"),
        ),
    });
    const client = new RpcClient({ transport });
    // A run that ended or a rename changes the PC's list: the next one is read fresh.
    client.onEvent((event) => {
      if (event.type === "agent_end" || event.type === "session_info_changed") this.deps.reads.invalidate(deviceId);
    });
    const rights = () => this.deviceRights(deviceId);
    return {
      sessionId: id,
      cwd: remotePath(deviceId, cwd),
      client,
      remote: {
        deviceId,
        deviceName,
        get connected() {
          return control.online && stream.connected;
        },
        get rights() {
          return rights();
        },
      },
    };
  }

  /** A run the runner has and this orchestrator did not know (it restarted): taken over shortly, unless a start here claimed it. */
  adopt(deviceId: string, sessionId: string): void {
    const id = remoteSessionId(deviceId, sessionId);
    if (!id || this.deps.processes.get(id) || this.adopting.has(id)) return;
    this.adopting.add(id);
    setTimeout(() => {
      if (this.deps.processes.get(id)) return void this.adopting.delete(id);
      void this.deps.processes
        .open({ sessionId: id, cwd: "" })
        .catch(() => undefined)
        .finally(() => this.adopting.delete(id));
    }, ADOPT_DELAY_MS).unref();
  }
}
