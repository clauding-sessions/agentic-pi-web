// Pi2Web's bridge: a pi extension the server loads into every pi it starts
// (`--extension`), for what pi's RPC protocol does not offer. It uses only
// pi's public extension API and talks to the server over the channel in
// wire.ts. Without Pi2Web's handoff (P2W_BRIDGE) it does nothing.
import { connect } from "./connect.ts";
import { takeCredentials } from "./handoff.ts";
import type { ExtensionApi, ExtensionContext } from "./pi-api.ts";
import { BridgeError, type Peer, type RequestHandler } from "./wire.ts";

const CONNECT_TIMEOUT_MS = 2_000;

export default function bridge(pi: ExtensionApi): void {
  const credentials = takeCredentials();
  if (!credentials) return;
  // The context of the current session runtime; pi makes it stale on reload
  // or session replacement, so it is dropped at session_shutdown.
  let ctx: ExtensionContext | undefined;
  let peer: Peer | undefined;
  const current = (): ExtensionContext => {
    if (!ctx) throw new BridgeError("No session is active.");
    return ctx;
  };

  const handlers = new Map<string, RequestHandler>([
    ["ping", () => ({ pid: process.pid, sessionId: ctx?.sessionManager.getSessionId() })],
    ["system_prompt", () => ({ systemPrompt: current().getSystemPrompt() })],
  ]);

  // Connecting is session-scoped (pi's advice: no sockets from the factory).
  // pi waits for this handler, so the channel is up before pi answers RPC.
  pi.on("session_start", async (event, eventCtx) => {
    ctx = eventCtx;
    if (peer?.open) return;
    peer = await connect(credentials, handlers, CONNECT_TIMEOUT_MS);
    peer?.emit("session_start", { reason: event.reason, sessionId: eventCtx.sessionManager.getSessionId() });
  });

  pi.on("session_shutdown", () => {
    ctx = undefined;
    peer?.close();
    peer = undefined;
  });
}
