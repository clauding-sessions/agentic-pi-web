// Sessions that run on a remote PC (T12.4). modules/remote registers a host
// with the process manager; a remote session is then a SessionProcess like a
// local one, whose RpcClient speaks to the runner's pi over the device's link
// instead of a child process. Ids and folders of remote sessions have their
// own namespace (@pi2web/shared/remote-ids), so nothing local is mistaken for
// them.
import type { RpcClient } from "@pi2web/pi-rpc";
import type { UsageRecord } from "@pi2web/shared/run-usage";
import type { BridgeActionChannel } from "./bridge-action.ts";
import { ProcessError, waitStarted } from "./process-errors.ts";
import type { OpenTarget } from "./processes.ts";
import { SessionProcess } from "./session-process.ts";

/** The device a remote session runs on; the host keeps `connected` current. */
export interface RemoteSessionInfo {
  deviceId: string;
  deviceName: string;
  /** The session's stream reaches the runner now; while not, pi works on there (PLAN §7.9). */
  connected: boolean;
  /** What the remote PC set for its sessions, once it said (protocol 1.2). */
  readonly rights: { sandbox: boolean; approvals: boolean } | undefined;
}

/** A session of a paired PC as the sidebar lists it: id and folder in the remote namespace. */
export interface RemoteSessionRow {
  id: string;
  cwd: string;
  name?: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  parentSessionId?: string;
  remote: { deviceId: string; deviceName: string; online: boolean };
}

/** One hit of a PC's session search, in the remote namespace. */
export interface RemoteSearchResult {
  session: RemoteSessionRow;
  entryId?: string;
  blockIndex: number;
  titleMatch?: boolean;
  before: string;
  match: string;
  after: string;
}

export interface RemoteOpenTarget {
  /** Resume this session (its orchestrator id); without it a new one starts in `cwd`. */
  sessionId?: string;
  /** The folder as the orchestrator names it (`/@remote/<device>/…`). */
  cwd?: string;
  /** The composer's tool preset for a new session; `[]` is Chat only. */
  toolNames?: readonly string[];
}

export interface RemoteOpened {
  sessionId: string;
  cwd: string;
  client: RpcClient;
  remote: RemoteSessionInfo;
}

/** One of pi's tools of a remote session; `active` says which a run gets. */
export interface RemoteTool {
  name: string;
  description: string;
  active: boolean;
}

/** A remote session's sandbox as its bridge on the PC reports it; its folders stay on the PC. */
export interface RemoteSandbox {
  enabled: boolean;
  network: boolean;
  state: "off" | "on" | "unavailable";
  reason?: string;
}

/** A remote PC's models for the selector before a session runs there (T12.4/7), with pi's settings that choose the list. */
export interface RemotePcModels {
  models: { id: string; provider: string; name: string; reasoning: boolean; input: string[]; thinkingLevelMap?: Record<string, string | null> }[];
  settings: { enabledModels?: string[]; defaultProvider?: string; defaultModel?: string; defaultThinkingLevel?: string; modelThinkingLevels?: Record<string, string> };
}

export interface RemoteSessionHost {
  ownsSession(sessionId: string): boolean;
  ownsPath(cwd: string): boolean;
  /** Starts or resumes the session on its PC, or takes over the run the runner still has. */
  open(target: RemoteOpenTarget): Promise<RemoteOpened>;
  /** The paired PCs' sessions; a PC out of reach shows the list it sent last. */
  listSessions(): Promise<RemoteSessionRow[]>;
  /** The paired PCs' hits for the sidebar's search, each with its session's row; a PC out of reach or before 1.5 gives none (T12.4/13). */
  searchSessions(query: string, signal?: AbortSignal): Promise<{ results: RemoteSearchResult[]; truncated: boolean }>;
  /** A remote session's file as its PC has it, or undefined (unknown id, PC out of reach, not in its allowed folders). */
  readSessionFile(sessionId: string): Promise<string | undefined>;
  /** What the session's PC reported last about sandbox and approvals; undefined while it never did. */
  rights(sessionId: string): RemoteSessionInfo["rights"];
  /** The running session's model names it from its first message, on its PC (T12.8/1); undefined when it gave no title. */
  title(sessionId: string, firstMessage: string): Promise<string | undefined>;
  /** The running session's tools, from its pi on the PC (T12.4/5). */
  tools(sessionId: string): Promise<RemoteTool[]>;
  /** Pins the session's tools on its PC (`[]`: none), or clears the pin. */
  setTools(sessionId: string, toolNames: readonly string[] | undefined): Promise<void>;
  /** The running session's sandbox; a runner before 1.5 answers with what its PC requires. */
  sandbox(sessionId: string): Promise<RemoteSandbox>;
  /** Turns the session's sandbox on or off on its PC; a sandbox the PC requires stays on. */
  setSandbox(sessionId: string, choice: { enabled: boolean; network: boolean }): Promise<RemoteSandbox>;
  /** Fork (`before` a message) or clone (`at` an entry, null: the leaf) of the running session, on its PC; the copy's id here. */
  copy(sessionId: string, request: { position: "at" | "before"; entryId: string | null }): Promise<{ sessionId: string; text?: string }>;
  /** The running session's bridge on its PC, for an action pi gives only to commands (navigate_tree). */
  actions(sessionId: string): BridgeActionChannel;
  /** The models a new session in this remote folder can use; undefined when the PC cannot say (offline, runner before 1.5). */
  models(cwd: string): Promise<RemotePcModels | undefined>;
}

/** A paired PC a task can be delegated to (T12.5): its folders as the PC names them. */
export interface RemotePc {
  id: string;
  name: string;
  online: boolean;
  folders: string[];
}

export interface RemoteTaskInput {
  /** The PC by name (case ignored) or by device id. */
  pc: string;
  /** One of the PC's allowed folders or a folder inside one, as the PC names it; may be left out when it has one. */
  folder?: string;
  prompt: string;
  /** The session's name, shown in the sidebar under the PC. */
  name?: string;
  /** A model of the PC's pi for this session (`provider/modelId` split), and its thinking level. */
  model?: { provider: string; modelId: string };
  thinkingLevel?: string;
  /** The session exists (its orchestrator id, the PC's name and the folder); called before the task is sent. */
  onSession?(sessionId: string, where: { pc: string; folder: string }): void;
}

export interface RemoteTaskResult {
  status: "completed" | "failed" | "aborted";
  /** The PC's name, or what the caller asked for when no PC matched. */
  pc: string;
  folder?: string;
  sessionId?: string;
  /** The assistant's answer (partial for a failed or stopped run). */
  result?: string;
  /** Why it failed or how a stop went; short and meant for the user and the model. */
  error?: string;
  /** The run's model usage on the PC, per provider and model (the caller records it with pi's appendUsage). */
  usage?: UsageRecord[];
}

/** Delegation to remote PCs: the `remote_task` tool and the workflow node "Remote agent" (modules/remote). */
export interface RemoteTasks {
  pcs(): RemotePc[];
  /** Runs the task in a new session on the PC and waits for its end, across disconnects; `signal` stops it. */
  run(input: RemoteTaskInput, signal?: AbortSignal): Promise<RemoteTaskResult>;
}

/** Opens the session through the host and tracks it as soon as its client exists; ready at pi's first answer. */
export async function startRemote(
  host: RemoteSessionHost,
  target: OpenTarget,
  manager: { track(proc: SessionProcess): void; startTimeoutMs: number },
): Promise<SessionProcess> {
  const toolNames = "toolNames" in target ? target.toolNames : "chatOnly" in target && target.chatOnly ? [] : undefined;
  const opened = await host.open({ ...(target.sessionId ? { sessionId: target.sessionId } : { cwd: target.cwd }), ...(toolNames ? { toolNames } : {}) });
  const proc = new SessionProcess(opened.sessionId, opened.cwd, opened.client, !target.sessionId, toolNames?.length === 0 ? "chat-only" : undefined);
  proc.remote = opened.remote;
  manager.track(proc);
  try {
    await waitStarted(proc, manager.startTimeoutMs);
  } catch (error) {
    proc.closing = true;
    await opened.client.close(1_000);
    throw error instanceof ProcessError ? error : new ProcessError("The remote PC did not start this session.");
  }
  proc.ready = true;
  return proc;
}
