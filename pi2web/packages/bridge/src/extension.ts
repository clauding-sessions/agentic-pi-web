// The bridge as pi loads it (`pi --extension <this file>`). It uses only pi's
// public extension API. pi re-creates extensions on /reload and when a command
// replaces the session, so the connection is per process (on a global), and
// each instance only lends it the context of the session it serves.
import { closeSync, constants, fstatSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { encodeRecord } from "@pi2web/pi-rpc/jsonl";
import { serveAuth, type ModelRegistryLike } from "./auth.ts";
import { livenessRegistry } from "./liveness.ts";
import { BridgePeer } from "./peer.ts";
import { BRIDGE_PROTOCOL, ENV_KEY_FILE, ENV_SOCKET, KeySchema, MAX_HELLO_BYTES, WelcomeSchema, type BridgeKey } from "./protocol.ts";

/** The part of pi's ExtensionContext the bridge uses. */
interface SessionContext {
  sessionManager: { getSessionId(): string; getSessionFile(): string | undefined };
  getSystemPrompt(): string;
  modelRegistry: ModelRegistryLike;
}

interface ExtensionApi {
  on(event: "session_start", handler: (event: { reason: string }, ctx: SessionContext) => unknown): void;
  on(event: "session_shutdown", handler: () => unknown): void;
}

interface ProcessState {
  /** Read once per process; null once used or when pi was not started by Pi2Web. */
  key?: (BridgeKey & { socket: string }) | null;
  peer?: BridgePeer;
  connecting?: Promise<BridgePeer | undefined>;
  ctx?: SessionContext;
}

const STATE_KEY = Symbol.for("pi2web/bridge/v1");
const CONNECT_TIMEOUT_MS = 5_000;

function processState(): ProcessState {
  const store = globalThis as Record<PropertyKey, unknown>;
  store[STATE_KEY] ??= {};
  return store[STATE_KEY] as ProcessState;
}

/** Takes the key out of the environment and off the disk before any tool can run. */
function takeKey(state: ProcessState): void {
  if (state.key !== undefined) return;
  const { [ENV_SOCKET]: socket, [ENV_KEY_FILE]: keyFile } = process.env;
  Reflect.deleteProperty(process.env, ENV_SOCKET);
  Reflect.deleteProperty(process.env, ENV_KEY_FILE);
  state.key = null;
  if (!socket || !keyFile) return;
  try {
    const fd = openSync(keyFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_HELLO_BYTES) return;
      const key = KeySchema.safeParse(JSON.parse(readFileSync(fd, "utf8")));
      if (key.success) state.key = { ...key.data, socket };
    } finally {
      closeSync(fd);
      unlinkSync(keyFile);
    }
  } catch {
    // No bridge for this process; pi works as without it.
  }
}

function connectOnce(state: ProcessState): Promise<BridgePeer | undefined> {
  if (state.peer?.open) return Promise.resolve(state.peer);
  if (state.connecting) return state.connecting;
  const key = state.key;
  if (!key) return Promise.resolve(undefined);
  // The key works once: a lost connection stays lost.
  state.key = null;
  state.connecting = handshake(key)
    .then((peer) => {
      serve(peer, state);
      state.peer = peer;
      return peer;
    })
    .catch(() => undefined)
    .finally(() => (state.connecting = undefined));
  return state.connecting;
}

function handshake(key: BridgeKey & { socket: string }): Promise<BridgePeer> {
  return new Promise((resolve, reject) => {
    const socket: Socket = connect(key.socket);
    let buffered = Buffer.alloc(0);
    const fail = (): void => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error("bridge handshake failed"));
    };
    const timer = setTimeout(fail, CONNECT_TIMEOUT_MS);
    socket.once("error", fail);
    socket.once("close", fail);
    socket.once("connect", () => {
      socket.write(encodeRecord({ type: "hello", protocol: BRIDGE_PROTOCOL, id: key.id, token: key.token, pid: process.pid }));
    });
    const onData = (chunk: Buffer): void => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf(0x0a);
      if (end === -1) {
        if (buffered.length > MAX_HELLO_BYTES) fail();
        return;
      }
      let welcome;
      try {
        welcome = WelcomeSchema.safeParse(JSON.parse(buffered.subarray(0, end).toString("utf8")));
      } catch {
        return fail();
      }
      if (!welcome.success || welcome.data.protocol !== BRIDGE_PROTOCOL) return fail();
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", fail);
      socket.off("close", fail);
      resolve(new BridgePeer(socket, buffered.subarray(end + 1)));
    };
    socket.on("data", onData);
  });
}

/** What the server may ask; always about the session the process serves now. */
function serve(peer: BridgePeer, state: ProcessState): void {
  const current = (): SessionContext => {
    if (!state.ctx) throw new Error("No session is active.");
    return state.ctx;
  };
  peer.handle("ping", () => ({ sessionId: current().sessionManager.getSessionId() }));
  peer.handle("get_system_prompt", () => ({ systemPrompt: current().getSystemPrompt() }));
  peer.handle("liveness", () => {
    const ctx = current();
    const sessionFile = ctx.sessionManager.getSessionFile();
    return { active: livenessRegistry().hasActiveProvider({ sessionId: ctx.sessionManager.getSessionId(), ...(sessionFile ? { sessionFile } : {}) }) };
  });
  serveAuth(peer, () => current().modelRegistry);
}

export default function bridge(pi: ExtensionApi): void {
  const state = processState();
  takeKey(state);
  // Before any session starts, so other extensions find it at their session_start.
  livenessRegistry();
  let mine: SessionContext | undefined;
  pi.on("session_start", async (event, ctx) => {
    mine = ctx;
    state.ctx = ctx;
    // Awaited, so the server has the bridge before pi answers its first command.
    const peer = await connectOnce(state);
    const sessionFile = ctx.sessionManager.getSessionFile();
    peer?.emit("session", { reason: event.reason, sessionId: ctx.sessionManager.getSessionId(), ...(sessionFile ? { sessionFile } : {}) });
  });
  pi.on("session_shutdown", () => {
    if (state.ctx === mine) state.ctx = undefined;
    mine = undefined;
  });
}
