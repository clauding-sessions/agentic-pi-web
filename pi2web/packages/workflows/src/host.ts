// What the engine needs from the server around it, as one interface: the engine knows nothing
// of pi, of Pi2Web's allow-list or of push. Every part is optional and fails closed: without a
// host no folder is allowed, no project is trusted and no agent profile exists.

import { WorkflowError } from "./errors.ts";

/** An agent profile as validation and the privilege check see it (06 §2, 12 §2.5). */
export interface AgentProfileSummary {
  name: string;
  enabled: boolean;
  tools: string[];
  loadExtensions: boolean;
  mcp?: "on" | "off";
}

export interface WorkflowNotification {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** A plugin package found by the server (bundled, Settings › Plugins). */
export interface DiscoveredPlugin {
  dir: string;
  origin: "bundled" | "package";
  /** The package source as pi lists it (`npm:…`, a path). */
  source?: string;
}

/** What the Pi Session node does to a session (rename, pin, read, export). Unknown ids throw `not_found`. */
export interface SessionActions {
  stats(sessionId: string): Promise<Record<string, unknown>>;
  /** The transcript as Markdown; `full` for a file export (no message limit). */
  markdown(sessionId: string, options: { full: boolean }): Promise<{ markdown: string; messageCount: number; omittedMessages: number }>;
  exportHtml(sessionId: string): Promise<{ html: string; fileName: string }>;
  rename(sessionId: string, name: string): Promise<void>;
  setUiState(sessionId: string, flag: { pinned: boolean } | { archived: boolean }): Promise<void>;
}

/** A paired remote PC (the orchestrator's RemotePc): its folders as the PC names them. */
export interface RemotePcSummary {
  id: string;
  name: string;
  online: boolean;
  folders: string[];
}

export interface RemoteTaskRequest {
  pc: string;
  folder?: string;
  prompt: string;
  name?: string;
  model?: { provider: string; modelId: string };
  thinkingLevel?: string;
  onSession?(sessionId: string): void;
}

export interface RemoteTaskOutcome {
  status: "completed" | "failed" | "aborted";
  pc: string;
  folder?: string;
  sessionId?: string;
  result?: string;
  error?: string;
}

/** Delegation to paired remote PCs (T12.5): the Remote agent node. */
export interface RemoteAgentHost {
  pcs(): RemotePcSummary[];
  /** Runs the task in a new session on the PC and waits for its end, across disconnects; `signal` stops it. */
  run(request: RemoteTaskRequest, signal?: AbortSignal): Promise<RemoteTaskOutcome>;
}

export interface WorkflowHost {
  /** Rejects a folder a workflow may not use (agents, commands, files, project workflows). */
  assertCwdAllowed?(cwd: string): Promise<void>;
  /** An explicit trust decision for the project (12 §4), not merely a folder that needs none. */
  isProjectTrusted?(cwd: string): boolean;
  /** The agent profiles for a folder; throwing counts as none. */
  agentProfiles?(cwd: string): AgentProfileSummary[];
  /** Whether subagents are switched on (Settings › Agents). */
  subagentsEnabled?(): boolean;
  /** A push notification (error workflows, interrupted runs, Pi Notify); returns the devices reached. */
  notify?(notification: WorkflowNotification): Promise<number>;
  /** Deletes agent sessions of pruned executions; running ones stay. Returns how many went. */
  deleteSessions?(sessionIds: string[]): Promise<number>;
  /** The plugin packages to load (11 §4). */
  discoverPlugins?(): Promise<DiscoveredPlugin[]>;
  /** The Pi Session node's operations. */
  sessions?: SessionActions;
  /**
   * Where pi writes session files, for the Pi Session Trigger's view of sessions the pi CLI runs
   * (triggers/cli-sessions.ts), and which of them the server runs itself (those it publishes).
   */
  cliSessions?: { sessionsDir: string; isServerSession(sessionId: string): boolean };
  /** The public listener's address (webhooks, forms, resumes) when no public URL is configured; undefined while it is off. */
  publicBaseUrl?(): string | undefined;
  /** The admin UI's address, for links to an execution (error workflows). */
  adminBaseUrl?(): string | undefined;
  /** Tasks on paired remote PCs; undefined where the server has no remote module. */
  remote?: RemoteAgentHost;
}

const HOST_KEY = Symbol.for("pi2web.workflowHost");

/** The service registers its host; nodes reach it here (one service per process, as the agent persistence). */
export function registerWorkflowHost(host: WorkflowHost | undefined): void {
  (globalThis as Record<symbol, WorkflowHost | undefined>)[HOST_KEY] = host;
}

export function workflowHost(): WorkflowHost {
  return (globalThis as Record<symbol, WorkflowHost | undefined>)[HOST_KEY] ?? {};
}

export async function denyAllFolders(cwd: string): Promise<void> {
  throw new WorkflowError("cwd_not_allowed", `Pi2Web may not work in "${cwd}"`);
}
