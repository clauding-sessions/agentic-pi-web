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

/** What the server may ask the bridge (T7.1). */
export interface BridgeMethods {
  ping: { params: undefined; result: { pid: number; sessionId?: string } };
  system_prompt: { params: undefined; result: { systemPrompt: string } };
}
