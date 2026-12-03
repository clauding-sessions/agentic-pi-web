// Pi2Web's bridge: a pi extension the server loads into every pi it starts
// (`--extension`), for what pi's RPC mode does not offer. It uses only pi's
// public extension API and Node's built-ins, so pi loads it like any other
// extension. Without Pi2Web's socket in the environment it does nothing.
//
// The socket path and a one-time token arrive in the environment. Both are
// removed at load, before any tool or `!` command can run, so pi's children
// do not inherit them. The token stays readable to the same user in the
// process's initial environment (/proc/<pid>/environ, `ps eww`); it is spent
// by the first connection, made in session_start, which pi awaits before it
// reads its first RPC command (see PLAN §8 E29).
import { connect, type Socket } from "node:net";
import {
  BRIDGE_PROTOCOL,
  ENV_SOCKET,
  ENV_TOKEN,
  MAX_SERVER_LINE_BYTES,
  type BridgeToServer,
  type RequestMessage,
  type SessionReason,
} from "./protocol.ts";
import { listProviders, queryUsage, type Registry } from "./auth.ts";

// The parts of pi's ExtensionAPI this file uses (pi is not a dependency).
interface SessionManager {
  getSessionId(): string;
  getSessionFile(): string | undefined;
}
interface Context {
  cwd: string;
  sessionManager: SessionManager;
  modelRegistry: Registry;
  getSystemPrompt(): string;
}
interface Api {
  on(event: "session_start", handler: (event: { reason: SessionReason }, ctx: Context) => Promise<void>): void;
  on(event: "session_shutdown", handler: (event: { reason: string }) => void): void;
}

const CONNECT_TIMEOUT_MS = 3_000;

/**
 * Lives as long as the pi process. A reload or a session switch loads a new
 * instance of this extension into the same process; it finds the connection
 * here instead of needing the token again.
 */
interface ProcessState {
  /** null: this pi was not started by Pi2Web. */
  config?: { socket: string; token: string } | null;
  connecting?: Promise<Socket | undefined>;
  socket?: Socket;
  /** The current instance's context; requests are answered with it. */
  ctx?: Context;
  owner?: object;
}

const KEY = Symbol.for("pi2web.bridge");

function processState(): ProcessState {
  const store = globalThis as unknown as Record<symbol, ProcessState | undefined>;
  return (store[KEY] ??= {});
}

export default function bridge(pi: Api): void {
  const state = processState();
  // Only the first instance in a process finds the environment; it is gone after.
  if (state.config === undefined) state.config = takeConfig();
  const instance = {};

  pi.on("session_start", async (event, ctx) => {
    state.ctx = ctx;
    state.owner = instance;
    const { config } = state;
    if (!config) return;
    state.connecting ??= open(config, state);
    const socket = await state.connecting;
    if (!socket) return;
    const sessionFile = ctx.sessionManager.getSessionFile();
    write(socket, {
      type: "session",
      reason: event.reason,
      sessionId: ctx.sessionManager.getSessionId(),
      ...(sessionFile ? { sessionFile } : {}),
      cwd: ctx.cwd,
    });
  });

  pi.on("session_shutdown", (event) => {
    if (state.owner === instance) {
      state.ctx = undefined;
      state.owner = undefined;
    }
    if (event.reason === "quit") state.socket?.end();
  });
}

/** Reads and removes the socket and token; null unless both look like Pi2Web's. */
function takeConfig(): { socket: string; token: string } | null {
  const socket = process.env[ENV_SOCKET];
  const token = process.env[ENV_TOKEN];
  Reflect.deleteProperty(process.env, ENV_SOCKET);
  Reflect.deleteProperty(process.env, ENV_TOKEN);
  if (!socket?.startsWith("/") || !token || !/^[\w.-]{16,200}$/.test(token)) return null;
  return { socket, token };
}

/** Connects and says hello; resolves once the server accepted it, or undefined (pi works on without Pi2Web's extras). */
function open(config: { socket: string; token: string }, state: ProcessState): Promise<Socket | undefined> {
  return new Promise((resolve) => {
    const socket = connect(config.socket);
    // The bridge must never keep pi alive or crash it.
    socket.unref();
    let welcomed = false;
    const timer = setTimeout(() => finish(false), CONNECT_TIMEOUT_MS);
    function finish(ok: boolean): void {
      clearTimeout(timer);
      if (ok) {
        state.socket = socket;
        resolve(socket);
      } else {
        socket.destroy();
        resolve(undefined);
      }
    }
    socket.on("error", () => finish(false));
    socket.on("close", () => {
      if (state.socket === socket) state.socket = undefined;
      if (!welcomed) finish(false);
    });
    socket.on("connect", () => write(socket, { type: "hello", protocol: BRIDGE_PROTOCOL, token: config.token, pid: process.pid }));
    readLines(socket, (message) => {
      if (!welcomed) {
        welcomed = message.type === "welcome" && message.protocol === BRIDGE_PROTOCOL;
        finish(welcomed);
        return;
      }
      if (message.type === "request" && typeof message.id === "string" && typeof message.method === "string") {
        void answer(socket, state, message as unknown as RequestMessage);
      }
    });
  });
}

async function answer(socket: Socket, state: ProcessState, request: RequestMessage): Promise<void> {
  try {
    const data = await run(state, request);
    write(socket, { type: "response", id: request.id, ok: true, data });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "Failed";
    write(socket, { type: "response", id: request.id, ok: false, error: message });
  }
}

function run(state: ProcessState, request: RequestMessage): unknown {
  const { ctx } = state;
  // Between a session's shutdown and the next one's start there is none.
  if (!ctx) throw new Error("No session is active.");
  switch (request.method) {
    case "ping":
      return { sessionId: ctx.sessionManager.getSessionId() };
    case "get_system_prompt":
      return { systemPrompt: ctx.getSystemPrompt() };
    case "get_auth_providers":
      return { providers: listProviders(ctx.modelRegistry, stringList(request.params?.ids)) };
    case "query_provider_usage": {
      const { providerId, url, keyPrefixUrl } = request.params ?? {};
      if (typeof providerId !== "string" || typeof url !== "string") throw new Error("Invalid request.");
      const alternate = keyPrefixUrl as { prefix?: unknown; url?: unknown } | undefined;
      return queryUsage(ctx.modelRegistry, {
        providerId,
        url,
        ...(typeof alternate?.prefix === "string" && typeof alternate.url === "string" ? { keyPrefixUrl: { prefix: alternate.prefix, url: alternate.url } } : {}),
      });
    }
    default:
      throw new Error("Unknown method.");
  }
}

const stringList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 1000) : []);

function write(socket: Socket, message: BridgeToServer): void {
  if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
}

/** JSON lines from the server; a line over the limit or not JSON ends the connection. */
function readLines(socket: Socket, onMessage: (message: Record<string, unknown>) => void): void {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        socket.destroy();
        return;
      }
      if (typeof message === "object" && message !== null && !Array.isArray(message)) onMessage(message as Record<string, unknown>);
    }
    if (Buffer.byteLength(buffer) > MAX_SERVER_LINE_BYTES) socket.destroy();
  });
}
