// The server's view of the bridge: where the extension lives, how it is told
// where to connect, and the channel both ends speak.
import { fileURLToPath } from "node:url";

export { BRIDGE_SOCKET_ENV, BRIDGE_TOKEN_ENV } from "./env.ts";
export { BRIDGE_PROTOCOL, BridgeError, DEFAULT_REQUEST_TIMEOUT_MS, MAX_RECORD_BYTES, Peer, parseRecord, type BridgeRecord, type NoteListener, type RequestHandler } from "./peer.ts";
export type { BridgeHello, BridgeSessionInfo } from "./extension.ts";
export type { BridgeProvider, PiAuthStatus } from "./auth.ts";

/** Absolute path of the extension, for `pi --extension`; pi loads TypeScript itself. */
export const BRIDGE_EXTENSION_PATH = fileURLToPath(new URL("./extension.ts", import.meta.url));
