// For the server: the channel and the protocol. pi loads extension.ts itself.
import { fileURLToPath } from "node:url";

export { ChannelError, Peer, RecordSocket, parseMessage, shortError } from "./channel.ts";
export * from "./protocol.ts";
export { USAGE_ENDPOINTS, isOfficialUsageOrigin } from "./providers.ts";

/** The file pi loads with `--extension`. */
export const BRIDGE_EXTENSION_PATH = fileURLToPath(new URL("./extension.ts", import.meta.url));
