// The bridge channel: JSON lines over a Unix socket between the bridge
// extension (inside one pi process) and the Pi2Web server. Shared by both
// ends; no imports, because pi loads the extension side on its own (jiti).
//
// bridge → server: `hello` (first line, carries the one-time token), then
//   `session` notices and `response`s to the server's requests.
// server → bridge: `welcome` (hello accepted), then `request`s.

export const BRIDGE_PROTOCOL = 1;

/** Set by the server for one pi process only; the bridge removes both from pi's environment at load. */
export const ENV_SOCKET = "P2W_BRIDGE_SOCKET";
export const ENV_TOKEN = "P2W_BRIDGE_TOKEN";

/** Largest line the server reads from a bridge (a system prompt can be long). */
export const MAX_BRIDGE_LINE_BYTES = 8 * 1024 * 1024;
/** Largest line the bridge reads from the server. */
export const MAX_SERVER_LINE_BYTES = 1024 * 1024;
/** A hello is short; anything longer before it is accepted ends the connection. */
export const MAX_HELLO_BYTES = 4096;

export type BridgeMethod = "ping" | "get_system_prompt" | "get_auth_providers" | "query_provider_usage";

/** pi's `session_start` reasons, as the bridge reports them. */
export type SessionReason = "startup" | "reload" | "new" | "resume" | "fork";

export interface HelloMessage {
  type: "hello";
  protocol: number;
  token: string;
  pid: number;
}

export interface SessionNotice {
  type: "session";
  reason: SessionReason;
  sessionId: string;
  sessionFile?: string;
  cwd: string;
}

export type ResponseMessage =
  | { type: "response"; id: string; ok: true; data: unknown }
  | { type: "response"; id: string; ok: false; error: string };

export interface WelcomeMessage {
  type: "welcome";
  protocol: number;
}

export interface RequestMessage {
  type: "request";
  id: string;
  method: BridgeMethod;
  params?: Record<string, unknown>;
}

export type BridgeToServer = HelloMessage | SessionNotice | ResponseMessage;
export type ServerToBridge = WelcomeMessage | RequestMessage;
