// The bridge channel between a pi process (the bridge extension) and the
// Pi2Web server: JSON records separated by LF over a Unix socket. The first
// record from the extension is `hello` with the process's key; the server
// answers `welcome` or `refused`. After that either side may send requests,
// responses and events. Both ends use this file and channel.ts; it has no
// dependencies, because pi loads the extension from its source.

export const BRIDGE_PROTOCOL = 1;

/** Set by the server for the pi it starts; the extension reads and removes them at load. */
export const ENV_SOCKET = "P2W_BRIDGE_SOCKET";
export const ENV_KEY_FILE = "P2W_BRIDGE_KEY_FILE";
/**
 * `required`: the sandbox is on for every session of this pi, whatever its
 * file says, and cannot be turned off. The remote runner sets it for a device
 * whose sandbox is on (its local setting, PLAN §7.4).
 */
export const ENV_SANDBOX = "P2W_BRIDGE_SANDBOX";
/**
 * A JSON list of MCP server names: this pi runs with `--no-mcp`, and the
 * bridge connects only these servers (mcp.ts). A workflow agent's choice of
 * servers holds this way even when its other servers would start a command.
 */
export const ENV_MCP_SERVERS = "P2W_BRIDGE_MCP_SERVERS";

/** 32 random bytes as hex. */
export const KEY_PATTERN = /^[0-9a-f]{64}$/;
/** A record larger than this closes the channel. A system prompt with context files fits easily. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const HANDSHAKE_TIMEOUT_MS = 5_000;

/** The session the extension instance belongs to (pi replaces the instance with the session). */
export interface BridgeSession {
  id: string;
  file?: string;
  cwd: string;
  /** pi's `session_start` reason: startup, reload, new, resume, fork. */
  reason: string;
}

export interface HelloFrame {
  t: "hello";
  v: number;
  key: string;
  pid: number;
  session: BridgeSession;
}
export interface WelcomeFrame {
  t: "welcome";
  v: number;
}
export interface RefusedFrame {
  t: "refused";
  reason: string;
}
export interface RequestFrame {
  t: "req";
  id: number;
  m: string;
  p?: unknown;
}
export interface ResponseFrame {
  t: "res";
  id: number;
  ok: boolean;
  r?: unknown;
  e?: { code: string; message: string };
}
export interface EventFrame {
  t: "evt";
  n: string;
  d?: unknown;
}
export type Frame = HelloFrame | WelcomeFrame | RefusedFrame | RequestFrame | ResponseFrame | EventFrame;

/** Requests the server sends to the extension. */
export const TO_BRIDGE = {
  ping: "ping",
  /** `{ systemPrompt: string }`: pi's current system prompt (ctx.getSystemPrompt()). */
  systemPrompt: "session.systemPrompt",
  /** `{ providers: ProviderInfo[] }`: every provider pi's model registry knows, with its login methods and auth status. */
  authProviders: "auth.providers",
  /** `{ providerId }` → UsageAnswer: the provider's own usage endpoint, asked with pi's credential inside pi. */
  providerUsage: "auth.usage",
  /**
   * AuthLoginRequest → `{}` once pi stored the credential: the provider's own login (pi's ModelRuntime), its steps
   * and questions as AUTH_EVENT. Fails with `cancelled` or `failed` and pi's message.
   */
  authLogin: "auth.login",
  /** `{ flowId, promptId, value }` → `{}`: the answer to an open question of a login. */
  authAnswer: "auth.answer",
  /** `{ flowId }` → `{}`: the login stops; nothing is stored. */
  authCancel: "auth.cancel",
  /** `{ ids }` → `{ names: Record<string, string> }`: pi's display names of these providers. */
  providerNames: "auth.providerNames",
  /** `{ providers? }` → ModelsRefreshAnswer: pi's catalogs fetched now (all, or these providers), then models.json read again. */
  modelsFetch: "models.fetch",
  /** → `{}`: models.json and pi's stored catalogs read again, without the network (an open session sees a change). */
  modelsReload: "models.reload",
  /** SessionCopyRequest → SessionCopyAnswer: one branch of a session file copied into a new session (session-copy.ts). */
  sessionCopy: "session.copy",
  /** ResourcesRequest → ResourcesAnswer: what pi's resolver loads in a folder, each resource on or off (resources.ts). */
  resourcesResolve: "resources.resolve",
  /** ResourcesRequest → SkillsAnswer: the skills pi loads in a folder, with pi's diagnostics (resources.ts). */
  skillsList: "skills.list",
  /** McpTestRequest → McpTestAnswer: pi connects one MCP server once and reports it (mcp-test.ts). */
  mcpTest: "mcp.test",
  /**
   * `{ action: "navigate_tree", targetId }` → `{ token }`: a session action pi gives only to commands, prepared to run
   * when the server sends the prompt `/${BRIDGE_COMMAND} <token>` (commands.ts).
   */
  prepareCommand: "command.prepare",
  /** `{ token }` → CommandOutcome: how the prepared action ended; asked after pi answered the prompt. */
  commandOutcome: "command.outcome",
  /** SideSetup → `{ tools }`: makes this new copy a side chat (its name, its entry, the boundary message). */
  sideSetup: "side.setup",
  /** `{ entries: { customType, data }[], name? }` → `{}`: a subagent's lifecycle entries (`pi-web:subagent*`), written by pi into its own file. */
  subagentEntries: "subagent.entries",
  /** SubagentReport → `{}` once pi took it: a background run's report for the parent, steered into a running turn or starting one (subagent-reports.ts). */
  subagentReport: "subagent.report",
  /** `{ sessionId, completedAt? }` → `{}`: the parent collected that result itself; a waiting report is dropped. */
  subagentReportWithdraw: "subagent.reportWithdraw",
  /** `{ kind: "subagent" | "remote-task", records: SubagentUsage[], note }` → `{}`: a delegated run's model usage, recorded in the session that delegated it (pi's appendUsage). */
  usageAppend: "usage.append",
  /** `{ task, maxTurns? }` → `{}`: a child's run starts with the task as the user's words (subagent-run.ts). */
  subagentRun: "subagent.run",
  /** → SubagentRunOutcome, or `{}` when no run started there: the settled run's outcome and usage. */
  subagentOutcome: "subagent.outcome",
  /** `{ inputFiles?, model?, inheritContext? }` → SubagentPrepareAnswer: what a new child takes from this parent. */
  subagentPrepare: "subagent.prepare",
  /** → ToolEntryView[]: every tool pi has (hidden ones left out), with whether it is active (the composer's Tools panel). */
  toolsGet: "tools.get",
  /** `{ toolNames? }` → `{}`: pin the session's built-in tools (a preset), or clear the pin; recorded as `pi-web:tool-selection` and applied. */
  toolsSet: "tools.set",
  /** → SandboxStatus: the session's sandbox choice and whether it runs (T8.1). */
  sandboxGet: "sandbox.get",
  /** `{ enabled, network }` → SandboxStatus: turn the sandbox on (only once it starts here) or off; recorded as `pi2web:sandbox`. */
  sandboxSet: "sandbox.set",
  /** → SandboxStatus: the granted folders changed; a sandbox that is on is set up again with them. */
  sandboxRefresh: "sandbox.refresh",
  /** `{ id, part }` → `{}`: the next piece of a model request's transcript (JSON text of its messages), before `model.stream`. */
  modelContext: "model.context",
  /** ModelStreamRequest → `{}`: one request of a remote PC through pi's model registry; its events follow as MODEL_EVENT. */
  modelStream: "model.stream",
  /** `{ id }` → `{}`: the remote PC stopped the request. */
  modelAbort: "model.abort",
  /** `{ message }` → `{ title: string | null }`: the session's model names it from its first message (session-title.ts). */
  sessionTitle: "session.title",
} as const;

/**
 * The events of one model request (T12.6), either way: `{ id, event }` with
 * pi-ai's stream event without `partial` (model-events.ts). From the control
 * process to the server; from a runner to its pi. The last is `done` or `error`.
 */
export const MODEL_EVENT = "model.event";

/** A model request, between the bridge and its server, after its transcript went as `model.context`. */
export interface ModelStreamRequest {
  id: string;
  provider: string;
  modelId: string;
  /** Provider-neutral options only (model-events.ts pickOptions). */
  options: Record<string, unknown>;
}

/** A piece of a transcript's JSON text: well under MAX_FRAME_BYTES even when every character needs escaping. */
export const MODEL_CONTEXT_PART_CHARS = 512 * 1024;
/** The longest transcript a model request carries, in characters of its JSON text. */
export const MAX_MODEL_CONTEXT_CHARS = 64 * 1024 * 1024;

/** What the server asks a new copy of a session to become a side chat with. */
export interface SideSetup {
  parentSessionId: string;
  createdAt: string;
  name: string;
  /** The tools a side chat may keep; the entry names those of them pi has active now. */
  allowedTools: string[];
  boundary: { customType: string; content: string };
  metaType: string;
}

/**
 * The bridge's command. Session control such as navigateTree is only in a command's context (ExtensionCommandContext),
 * so the server runs it as a prompt; the server hides it from the command list.
 */
export const BRIDGE_COMMAND = "pi2web-bridge";
export const COMMAND_TOKEN_PATTERN = /^[0-9a-f]{32}$/;
export const COMMAND_TOKEN_TTL_MS = 30_000;

/** `summarize`: pi summarizes the branch left behind into the new one (pi's /tree "Summarize"). */
export type BridgeAction = { action: "navigate_tree"; targetId: string; summarize?: boolean };

export type CommandOutcome =
  | { status: "done"; result: { cancelled: boolean } }
  /** pi refused or failed; `message` is pi's, at most 300 characters. */
  | { status: "failed"; message: string }
  /** No command ran with the token (never sent, expired, or already asked). */
  | { status: "unknown" };

export interface ProviderInfo {
  id: string;
  name: string;
  hasApiKeyLogin: boolean;
  hasOAuth: boolean;
  oauthName?: string;
  status: { configured: boolean; source?: string };
  modelCount: number;
}

export interface AuthLoginRequest {
  flowId: string;
  providerId: string;
  type: "oauth" | "api_key";
}

/** A login's step as the server sees it (pi-ai's AuthEvent, and its questions with an id to answer). */
export type AuthFlowEvent =
  | { type: "info"; message: string; links?: { url: string; label?: string }[] }
  | { type: "auth_url"; url: string; instructions?: string }
  | { type: "device_code"; userCode: string; verificationUri: string; intervalSeconds?: number; expiresInSeconds?: number }
  | { type: "progress"; message: string }
  | { type: "prompt"; promptId: string; kind: "text" | "secret" | "select" | "manual_code"; message: string; placeholder?: string; options?: { id: string; label: string }[] }
  /** The question was settled another way (the browser came back to pi's callback): no answer is needed. */
  | { type: "prompt_closed"; promptId: string };

/** A login's steps, from the bridge to the server: `{ flowId, event }`. */
export const AUTH_EVENT = "auth.event";

/**
 * A branch of `file` copied into a new session, as pi's /fork and /clone copy it, without touching the session that
 * runs on `file`. `at`: the copy ends at `entryId` (null: the file's leaf); `before`: it ends before the user message
 * `entryId`, whose text comes back. `cwd`: the copy's folder (a session whose own folder is gone). `name`: the copy's.
 */
export interface SessionCopyRequest {
  file: string;
  position: "at" | "before";
  entryId: string | null;
  cwd?: string;
  name?: string;
}

/** The copy; an empty one (a fork from the first message) has its header alone until its first message. */
export interface SessionCopyAnswer {
  sessionId: string;
  file: string;
  text?: string;
}

export type { McpTestAnswer, McpTestRequest, ResolvedResourceView, ResourcesAnswer, ResourcesRequest, SkillsAnswer } from "./settings-protocol.ts";
export type { SubagentInputFile, SubagentPrepareAnswer, SubagentReport, SubagentRunOutcome, SubagentToolAnswer, SubagentToolConfig, SubagentUsage } from "./subagent-protocol.ts";

export interface ModelsRefreshAnswer {
  aborted: boolean;
  /** Providers whose catalog could not be fetched, with pi's message. */
  errors: { providerId: string; message: string }[];
}

export type UsageAnswer =
  | { status: "ready"; payload: Record<string, unknown> }
  | { status: "auth-unavailable" | "query-failed" };

/** Requests the extension sends to the server. */
export const TO_SERVER = {
  ping: "ping",
  /** → SubagentToolConfig: whether this session gets the subagent tools, and their descriptions. */
  subagentTools: "subagent.tools",
  /** `{ tool, toolCallId, params }` → SubagentToolAnswer: one call of `Agent`, `get_subagent_result` or `steer_subagent`. */
  subagentCall: "subagent.call",
  /** `{ toolCallId }` → `{}`: the call was stopped (the parent's Stop): a foreground run it waits for is stopped, a wait ends. */
  subagentCancel: "subagent.cancel",
  /** PermissionCheck → PermissionAnswer: may this tool call run (T7.4)? Asked for every call, nested ones included. */
  permissionCheck: "permission.check",
  /** `{ token, remember }` → `{}`: an asked call's dialog ended (answered, closed or stopped); `remember`: allowed for the rest of the session. */
  permissionSettled: "permission.settled",
  /** → SandboxGrants: the folders the user granted the sandbox for this process's project, and Pi2Web's own to hide. */
  sandboxFolders: "sandbox.folders",
  /** → WorkflowToolsConfig: the tools of a workflow agent (its sub-workflows) or of a builder session; none elsewhere. */
  workflowTools: "workflow.tools",
  /** `{ tool, toolCallId, params }` → WorkflowToolAnswer: one call of such a tool. */
  workflowCall: "workflow.call",
  /** `{ token, confirmed }` → WorkflowToolAnswer: the person's answer to the question a call asked (`confirm`). */
  workflowConfirm: "workflow.confirm",
  /** `{ toolCallId }` → `{}`: the call was stopped; its run is stopped too. */
  workflowCancel: "workflow.cancel",
  /** → RemoteToolConfig: whether this session gets `remote_task` (orchestrator mode with a paired PC, T12.5). */
  remoteTools: "remote.tools",
  /** `{ toolCallId, params }` → ToolAnswer: one `remote_task` call; answered when the remote run ends. */
  remoteCall: "remote.call",
  /** `{ toolCallId }` → `{}`: the call was stopped; the remote run is stopped (after the PC's reconnect, if it is away). */
  remoteCancel: "remote.cancel",
  /** → `{ providers }` (remote-protocol's ModelOffer): the orchestrator's models a runner's pi registers (T12.6); none elsewhere. */
  modelOffer: "model.offer",
  /** `{ id, part }` → `{}`: the next piece of a model request's transcript. */
  modelContext: "model.context",
  /** ModelStreamRequest → `{}`: send the request; its events come back as MODEL_EVENT. */
  modelCall: "model.call",
  /** `{ id }` → `{}`: pi stopped the request. */
  modelCancel: "model.cancel",
} as const;

/** `enabled: false` registers no `remote_task`; `description` names the paired PCs and their folders. */
export interface RemoteToolConfig {
  enabled: boolean;
  description: string;
}

/** A tool's result as the model and the page see it. */
export interface ToolAnswer {
  text: string;
  details?: Record<string, unknown>;
  isError?: boolean;
}

/** A tool the server defines for this session; `parameters` is JSON Schema. */
export interface WorkflowToolDef {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  /** How long the bridge waits for the answer, in milliseconds. */
  timeoutMs: number;
}

export interface WorkflowToolsConfig {
  tools: WorkflowToolDef[];
}

/** A tool's result, or a question for the person first (the answer goes back with `workflow.confirm`). */
export type WorkflowToolAnswer =
  | { text: string; details?: Record<string, unknown>; isError?: boolean }
  | { confirm: { title: string; message: string }; token: string };

export const MAX_WORKFLOW_TOOLS = 64;

/** What the server answers `sandbox.folders` with (packages/sandbox's SandboxFolder; at most MAX_SANDBOX_FOLDERS). */
export interface SandboxGrants {
  folders: { path: string; access: "read" | "write" }[];
  /** Pi2Web's own folders (its state): hidden from the commands, even inside a granted folder. */
  hidden: string[];
  /** Tools that run outside the sandbox (other extensions', MCP): asked about (the default) or run unasked (T8.1/1). */
  outsideTools?: "ask" | "allow";
  /** Sensitive places the user freed (packages/sandbox's sensitive.ts): writable in a write grant, a socket folder reachable. */
  writableSensitive?: string[];
}

export const MAX_SANDBOX_FOLDERS = 100;

/** One tool call as the permission rules see it: its name, and the shell command or file path its input names. */
export interface PermissionCheck {
  toolCallId: string;
  toolName: string;
  command?: string;
  path?: string;
  /** The session runs in a sandbox and this tool runs outside it: asked about unless a rule denies it (T8.1/1). */
  outsideSandbox?: boolean;
}

export type PermissionAnswer =
  | { action: "allow" }
  | { action: "deny"; reason: string }
  /** Ask the user, with `title` as the dialog's text; `token` lets the answer be remembered for the session. */
  | { action: "ask"; title: string; token: string };

/** The choices of the permission dialog, in order. */
export const PERMISSION_CHOICES = { allow: "Allow", allowSession: "Allow in this session", deny: "Deny" } as const;
