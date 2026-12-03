// The bridge channel: JSONL frames over a Unix socket between the pi
// extension (one per pi process) and the server. Shared by both ends; no
// dependencies, because the extension side runs inside pi.

export const BRIDGE_PROTOCOL = 1;

/** Set by the server for one pi process; the extension removes both at load, so commands the agent runs never inherit them. */
export const ENV_SOCKET = "P2W_BRIDGE_SOCKET";
export const ENV_TOKEN = "P2W_BRIDGE_TOKEN";

/** Largest frame either side accepts; the sender answers with an error instead of sending a larger one. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
/** Before the hello is accepted, the server reads no more than this. */
export const MAX_HELLO_BYTES = 4 * 1024;
export const MAX_ID_LENGTH = 64;
export const MAX_ERROR_LENGTH = 300;

export type Frame =
  /** First frame of the extension: proves which pi process it is. */
  | { type: "hello"; protocol: number; token: string; pid: number }
  /** The server accepted the hello. */
  | { type: "welcome"; protocol: number }
  | { type: "request"; id: string; method: string; params?: unknown }
  | { type: "response"; id: string; result?: unknown; error?: string }
  | { type: "event"; event: string; data?: unknown };

/** What the server asks the extension. */
export interface BridgeMethods {
  ping: { params: Record<string, never>; result: { sessionId: string | null } };
  /** pi's current system prompt (`ctx.getSystemPrompt()`). */
  systemPrompt: { params: Record<string, never>; result: { systemPrompt: string } };
}

/** What the extension tells the server unasked. */
export interface BridgeEvents {
  /** pi started a session runtime: at startup and after new, resume, fork, reload. */
  session: { reason: string; sessionId: string; sessionFile: string | null; cwd: string };
}
