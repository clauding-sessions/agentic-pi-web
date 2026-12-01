// The pi types the web app uses, written out locally: Pi2Web runs the system
// pi and bundles no pi packages. They follow pi 1.7.0 (pi-coding-agent,
// pi-agent-core, pi-ai, pi-mcp); only fields the UI reads or writes matter.

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** How the model reaches an MCP server's tools (`mcp.json` `exposure`). */
export type McpExposure = "codemode" | "deferred" | "direct" | "hidden";

interface McpServerConfigBase {
  description?: string;
  enabled?: boolean;
  /** Per-request timeout in seconds. */
  timeout?: number;
  exposure?: McpExposure;
  toolExposure?: Record<string, McpExposure>;
}

export interface McpStdioServerConfig extends McpServerConfigBase {
  type?: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpOAuthConfig {
  clientId?: string;
  clientSecret?: string;
  callbackPort?: number;
  callbackUrl?: string;
  scope?: string;
  clientName?: string;
  clientRegistration?: "auto" | "dcr" | "cimd";
  authServerMetadataUrl?: string;
}

export interface McpHttpServerConfig extends McpServerConfigBase {
  type?: "http";
  url: string;
  headers?: Record<string, string>;
  oauth?: McpOAuthConfig;
  auth?: { provider: string };
}

export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig;

export interface ResourceCollision {
  resourceType: "extension" | "skill" | "prompt" | "theme";
  name: string;
  winnerPath: string;
  loserPath: string;
  winnerSource?: string;
  loserSource?: string;
}

export interface ResourceDiagnostic {
  type: "warning" | "error" | "collision";
  message: string;
  path?: string;
  collision?: ResourceCollision;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  reasoning?: number;
  imageOutput?: number;
  totalTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
}

export type StopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";

export interface ToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  thoughtSignature?: string;
  namespace?: string;
  argumentsError?: string;
}

/**
 * A streaming step of an assistant reply as pi's JSON and RPC modes write it:
 * without the cumulative `partial` message, and with the call's `id` and
 * `toolName` on `toolcall_start` (pi's `modes/json-event.ts`).
 */
export type JsonAssistantMessageEvent =
  | { type: "start" }
  | { type: "text_start"; contentIndex: number }
  | { type: "text_delta"; contentIndex: number; delta: string }
  | { type: "text_end"; contentIndex: number; content: string }
  | { type: "thinking_start"; contentIndex: number }
  | { type: "thinking_delta"; contentIndex: number; delta: string }
  | { type: "thinking_end"; contentIndex: number; content: string }
  | { type: "toolcall_start"; contentIndex: number; id: string; toolName: string }
  | { type: "toolcall_delta"; contentIndex: number; delta: string }
  | { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall }
  | { type: "done"; reason: Extract<StopReason, "stop" | "length" | "toolUse" | "deferred">; message: Record<string, unknown> }
  | { type: "error"; reason: Extract<StopReason, "aborted" | "error">; error: Record<string, unknown> };

export interface JsonMessageUpdateEvent {
  type: "message_update";
  usage: Usage;
  assistantMessageEvent: JsonAssistantMessageEvent;
}

/** The other session events (pi's `docs/json.md`); the UI reads their fields itself. */
export interface JsonOtherSessionEvent {
  type:
    | "agent_start" | "agent_end" | "agent_settled" | "turn_start" | "turn_end"
    | "message_start" | "message_end"
    | "tool_execution_start" | "tool_execution_update" | "tool_execution_end"
    | "queue_update" | "compaction_start" | "compaction_end" | "entry_appended"
    | "session_info_changed" | "thinking_level_changed" | "auto_retry_start" | "auto_retry_end"
    | "summarization_retry_scheduled" | "summarization_retry_attempt_start" | "summarization_retry_finished"
    | "bash_execution_update";
  [field: string]: unknown;
}

/** A session event as `pi --mode rpc` writes it. */
export type JsonAgentSessionEvent = JsonMessageUpdateEvent | JsonOtherSessionEvent;
