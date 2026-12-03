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
} as const;

export interface ProviderInfo {
  id: string;
  name: string;
  hasApiKeyLogin: boolean;
  hasOAuth: boolean;
  oauthName?: string;
  status: { configured: boolean; source?: string };
  modelCount: number;
}

export type UsageAnswer =
  | { status: "ready"; payload: Record<string, unknown> }
  | { status: "auth-unavailable" | "query-failed" };

/** Requests the extension sends to the server. */
export const TO_SERVER = {
  ping: "ping",
} as const;
