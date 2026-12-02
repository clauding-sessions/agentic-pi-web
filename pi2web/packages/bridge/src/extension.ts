// The bridge: a pi extension Pi2Web loads into every pi it starts
// (`pi --extension <this file>`). It uses only pi's public extension API and
// talks to the server over the socket the server named, authenticated by the
// token the server gave this one process (env.ts). Run anywhere else (no such
// variables), it does nothing.
//
// pi replaces its extension runtime on /reload and on a session switch
// (new, resume, fork): this file is loaded again each time. The channel
// belongs to the process, so it lives on globalThis and outlasts the
// instances; each instance binds its own handlers and pi's current context.
import { connect } from "node:net";
import { authMethods, type PiModelRegistry } from "./auth.ts";
import { BRIDGE_SOCKET_ENV, BRIDGE_TOKEN_ENV } from "./env.ts";
import { BRIDGE_PROTOCOL, BridgeError, Peer, type RequestHandler } from "./peer.ts";

/** The parts of pi's extension API the bridge uses (docs/extensions.md in pi's package). */
export interface PiContext {
  cwd: string;
  sessionManager: { getSessionId(): string; getSessionFile(): string | undefined };
  getSystemPrompt(): string;
  modelRegistry: PiModelRegistry;
}
export interface PiApi {
  on(event: "session_start" | "session_shutdown", handler: (event: { reason: string }, ctx: PiContext) => unknown): void;
}

export interface BridgeSessionInfo {
  /** Why pi started this runtime: startup, reload, new, resume, fork. */
  reason: string;
  sessionId: string;
  sessionFile: string | null;
  cwd: string;
}

/** The first request on a new channel; the server answers only this until it succeeds. */
export interface BridgeHello {
  token: string;
  protocol: number;
  pid: number;
  session: BridgeSessionInfo;
}

interface Link {
  socketPath: string;
  token: string;
  peer?: Peer;
  connecting?: Promise<Peer | undefined>;
  /** pi's context of the current runtime; unset while pi replaces it. */
  ctx?: PiContext;
  methods: Map<string, RequestHandler>;
}

const LINK = Symbol.for("pi2web.bridge.link");
const CONNECT_TIMEOUT_MS = 5_000;

type Global = typeof globalThis & { [LINK]?: Link };

/** The process's channel settings, taken from the environment once and then kept off it. */
function link(): Link | undefined {
  const global = globalThis as Global;
  const { [BRIDGE_SOCKET_ENV]: socketPath, [BRIDGE_TOKEN_ENV]: token } = process.env;
  Reflect.deleteProperty(process.env, BRIDGE_SOCKET_ENV);
  Reflect.deleteProperty(process.env, BRIDGE_TOKEN_ENV);
  if (!global[LINK] && socketPath && token) global[LINK] = { socketPath, token, methods: new Map() };
  return global[LINK];
}

function sessionInfo(reason: string, ctx: PiContext): BridgeSessionInfo {
  return { reason, sessionId: ctx.sessionManager.getSessionId(), sessionFile: ctx.sessionManager.getSessionFile() ?? null, cwd: ctx.cwd };
}

/** Opens the channel and says hello; undefined when the server is not there or refuses. */
function open(state: Link, session: BridgeSessionInfo): Promise<Peer | undefined> {
  return new Promise((resolve) => {
    const socket = connect(state.socketPath);
    const timer = setTimeout(() => socket.destroy(), CONNECT_TIMEOUT_MS);
    socket.once("error", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    socket.once("connect", () => {
      clearTimeout(timer);
      const peer = new Peer(socket);
      for (const [method, handler] of state.methods) peer.handle(method, handler);
      const hello: BridgeHello = { token: state.token, protocol: BRIDGE_PROTOCOL, pid: process.pid, session };
      peer.request("hello", hello, { timeoutMs: CONNECT_TIMEOUT_MS }).then(
        () => resolve(peer),
        () => {
          peer.close();
          resolve(undefined);
        },
      );
    });
  });
}

/** The current context, or the answer that pi is switching sessions. */
function current(state: Link): PiContext {
  if (!state.ctx) throw new BridgeError("pi is switching sessions.");
  return state.ctx;
}

function bindMethods(state: Link): void {
  const methods: Record<string, RequestHandler> = {
    ping: () => ({ pong: true }),
    session: () => sessionInfo("current", current(state)),
    system_prompt: () => current(state).getSystemPrompt(),
    ...authMethods(
      () => current(state).modelRegistry,
      () => state.peer,
    ),
  };
  for (const [method, handler] of Object.entries(methods)) {
    state.methods.set(method, handler);
    state.peer?.handle(method, handler);
  }
}

export default function bridge(pi: PiApi): void {
  const state = link();
  if (!state) return;
  bindMethods(state);

  pi.on("session_start", async (event, ctx) => {
    state.ctx = ctx;
    const session = sessionInfo(event.reason, ctx);
    if (state.peer && !state.peer.closed) {
      state.peer.notify("session", session);
      return;
    }
    // The first runtime connects; a later one finds the channel open.
    state.connecting ??= open(state, session).then((peer) => {
      state.peer = peer;
      state.connecting = undefined;
      return peer;
    });
    await state.connecting;
  });

  pi.on("session_shutdown", (event) => {
    state.ctx = undefined;
    if (event.reason !== "quit") return;
    state.peer?.close();
    state.peer = undefined;
  });
}
