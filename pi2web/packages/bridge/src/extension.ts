// Pi2Web's bridge: a pi extension the server loads into every pi process it
// starts (`--extension`), for what pi's RPC protocol does not carry. It uses
// only pi's public extension API and talks to the server over the bridge
// channel (protocol.ts). Started by anything else, it does nothing.
import { connect } from "node:net";
import { BridgeError, Peer } from "./peer.ts";
import { BRIDGE_PROTOCOL, ENV_SOCKET, ENV_TOKEN, MAX_ERROR_LENGTH, MAX_ID_LENGTH, type BridgeEvents, type Frame } from "./protocol.ts";
import type { ExtensionApi, ExtensionContext } from "./pi-api.ts";

/** Lives as long as the pi process: pi runs the extension factory again for every session runtime (new, resume, fork, reload). */
export interface BridgeState {
  socketPath: string;
  token: string;
  peer?: Peer;
  /** The current runtime's context; pi's docs forbid using one from a replaced runtime. */
  ctx?: ExtensionContext;
}

export interface BridgeStore {
  state?: BridgeState;
}

const GLOBAL_KEY = Symbol.for("pi2web.bridge");

export default function bridge(pi: ExtensionApi): void {
  const store = ((globalThis as Record<symbol, BridgeStore | undefined>)[GLOBAL_KEY] ??= {});
  installBridge(pi, process.env, store);
}

/** The extension, with its environment and process-wide store passed in (tests). */
export function installBridge(pi: ExtensionApi, env: NodeJS.ProcessEnv, store: BridgeStore): void {
  const socketPath = env[ENV_SOCKET];
  const token = env[ENV_TOKEN];
  // Gone before any tool runs: pi's bash reads process.env per command.
  Reflect.deleteProperty(env, ENV_SOCKET);
  Reflect.deleteProperty(env, ENV_TOKEN);
  if (!store.state && socketPath && token) store.state = { socketPath, token };
  const state = store.state;
  if (!state) return;

  // pi's docs: open sockets in session_start, not in the factory.
  pi.on("session_start", (event, ctx) => {
    state.ctx = ctx;
    quietly(() => {
      const peer = ensureConnected(state);
      const data: BridgeEvents["session"] = {
        reason: String(event.reason),
        sessionId: ctx.sessionManager.getSessionId(),
        sessionFile: ctx.sessionManager.getSessionFile() ?? null,
        cwd: ctx.cwd,
      };
      peer?.send({ type: "event", event: "session", data });
    });
  });
  pi.on("session_shutdown", (event) => {
    state.ctx = undefined;
    if (event.reason === "quit") quietly(() => state.peer?.close());
  });
}

/** The bridge never disturbs pi: a failure here only costs Pi2Web its extras. */
function quietly(work: () => void): void {
  try {
    work();
  } catch {
    // Nothing to report to: stdout is pi's RPC channel.
  }
}

function ensureConnected(state: BridgeState): Peer | undefined {
  if (state.peer && !state.peer.isClosed) return state.peer;
  // A missing server shows as a socket error later: the peer closes and pi works on without the extras.
  const peer = new Peer(connect(state.socketPath), { parse: parseServerFrame, idPrefix: "b" });
  peer.send({ type: "hello", protocol: BRIDGE_PROTOCOL, token: state.token, pid: process.pid });
  registerMethods(peer, state);
  state.peer = peer;
  return peer;
}

function registerMethods(peer: Peer, state: BridgeState): void {
  const current = (): ExtensionContext => {
    if (!state.ctx) throw new BridgeError("No session is active.");
    return state.ctx;
  };
  peer.handle("ping", () => ({ sessionId: state.ctx?.sessionManager.getSessionId() ?? null }));
  peer.handle("systemPrompt", () => ({ systemPrompt: current().getSystemPrompt() }));
}

/** What the server may send. Checked by hand: this side runs inside pi and brings no dependencies. */
export function parseServerFrame(value: unknown): Frame | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const id = typeof v.id === "string" && v.id.length > 0 && v.id.length <= MAX_ID_LENGTH ? v.id : undefined;
  switch (v.type) {
    case "welcome":
      return typeof v.protocol === "number" ? { type: "welcome", protocol: v.protocol } : undefined;
    case "request":
      return id && typeof v.method === "string" && v.method.length <= 64 ? { type: "request", id, method: v.method, params: v.params } : undefined;
    case "response":
      if (!id || (v.error !== undefined && typeof v.error !== "string")) return undefined;
      return { type: "response", id, result: v.result, ...(typeof v.error === "string" ? { error: v.error.slice(0, MAX_ERROR_LENGTH) } : {}) };
    default:
      return undefined;
  }
}
