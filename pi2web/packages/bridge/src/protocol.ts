// The bridge channel between a pi process (the bridge extension) and the
// Pi2Web server: JSON records, one per line, over a Unix socket. The bridge
// connects and says hello with its process's secret; after the server's
// welcome both sides may send requests, responses and events.
// Kept free of dependencies: pi loads this file into its own process.

export const PROTOCOL_VERSION = 1;

/** Variables the server sets for each pi process; the bridge removes them from pi's environment at load. */
export const ENV_SOCKET = "P2W_BRIDGE_SOCKET";
export const ENV_TOKEN = "P2W_BRIDGE_TOKEN";

/** The hello must come within this time and fit this size, or the server hangs up. */
export const HELLO_TIMEOUT_MS = 5_000;
export const MAX_HELLO_BYTES = 4 * 1024;
/** A system prompt with large context files must fit. */
export const MAX_RECORD_BYTES = 16 * 1024 * 1024;

export interface Hello {
  type: "hello";
  protocol: number;
  token: string;
  pid: number;
}

export interface Welcome {
  type: "welcome";
  protocol: number;
}

export interface Request {
  type: "request";
  id: string;
  method: string;
  params?: unknown;
}

export type Response = { type: "response"; id: string; ok: true; result?: unknown } | { type: "response"; id: string; ok: false; error: string };

export interface Event {
  type: "event";
  name: string;
  data?: unknown;
}

export type Message = Request | Response | Event;

/** A provider of pi's model runtime as Settings › Models lists it (T6.2). */
export interface AuthProviderInfo {
  id: string;
  name: string;
  /** The provider declares an API-key login. */
  apiKeyLogin: boolean;
  /** The label of its account sign-in, when it has one. */
  oauthName?: string;
  /** pi's `getProviderAuthStatus()`. */
  status: { configured: boolean; source?: string };
  /** What auth.json holds for it, when its credential comes from there. */
  credentialType?: "api_key" | "oauth";
  modelCount: number;
  /** Registered by an extension: `pi auth login` (which loads none) does not know it. */
  extension: boolean;
}

export type ProviderUsageAnswer = { status: "ready"; payload: Record<string, unknown> } | { status: "auth-unavailable" | "query-failed" };
/** A move of pi's leaf, as `ctx.navigateTree()` takes it (T7.2). */
export interface TreeNavigation {
  targetId: string;
  summarize?: boolean;
  customInstructions?: string;
  replaceInstructions?: boolean;
  label?: string;
}

export type TreeOutcome = { cancelled: boolean } | { error: string };

/** What the server may ask the bridge. */
export interface BridgeMethods {
  ping: { params: undefined; result: { pid: number; sessionId?: string } };
  system_prompt: { params: undefined; result: { systemPrompt: string } };
  auth_providers: { params: undefined; result: { providers: AuthProviderInfo[] } };
  /** The provider's usage endpoint, asked inside pi with pi's own credentials: they never leave the pi process. */
  provider_usage: { params: { providerId: string }; result: ProviderUsageAnswer };
  /** Arms a navigation; the server then sends `/<TREE_COMMAND> <nonce>` as a prompt. */
  tree_arm: { params: TreeNavigation; result: { command: string } };
  /** The navigation's outcome once that prompt was handled. */
  tree_outcome: { params: { nonce: string }; result: TreeOutcome };
}
