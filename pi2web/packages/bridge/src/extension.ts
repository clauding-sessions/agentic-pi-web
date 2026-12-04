// The Pi2Web bridge: a pi extension the server loads into every pi it starts
// (`--extension`). It reaches what RPC does not offer through pi's public
// extension API only, and talks to the server over a Unix socket.
//
// Rules for code in this file: pi runs it in its own process, in RPC mode, so
// nothing may write to stdout (that is pi's protocol) and nothing may throw
// into pi. No dependencies beyond Node: the file is loaded as is.
import { connect, type Socket } from "node:net";
import { Peer, type Handler } from "./peer.ts";
import { ENV_CHANNEL, ENV_SOCKET, ENV_TOKEN, LineReader, MAX_FRAME_BYTES, MAX_HELLO_BYTES, PROTOCOL_VERSION, encodeFrame, type Frame } from "./protocol.ts";

/** The parts of pi's extension API the bridge uses (docs/extensions.md in pi's package). */
interface SessionManager {
  getSessionId(): string;
  getSessionFile(): string | undefined;
}
export interface BridgeContext {
  cwd: string;
  sessionManager: SessionManager;
  getSystemPrompt(): string;
}
type SessionEvent = { reason: string };
export interface BridgeApi {
  on(event: "session_start" | "session_shutdown", handler: (event: SessionEvent, ctx: BridgeContext) => void): void;
}

interface Credentials {
  socket: string;
  channel: string;
  token: string;
}

const STASH = Symbol.for("pi2web.bridge.credentials");
/** Frames written before the server's welcome; more than this is a broken server. */
const MAX_QUEUED_FRAMES = 100;

/**
 * Reads the channel credentials and removes them from the environment, so
 * commands the agent runs never inherit the secret (pi copies process.env when
 * it starts one). pi loads extensions again on a reload, after the variables
 * are gone: the first load keeps them for later ones in a process-wide slot.
 */
function takeCredentials(env: NodeJS.ProcessEnv): Credentials | undefined {
  const take = (name: string): string | undefined => {
    const value = env[name];
    Reflect.deleteProperty(env, name);
    return value;
  };
  const socket = take(ENV_SOCKET);
  const channel = take(ENV_CHANNEL);
  const token = take(ENV_TOKEN);
  const slot = globalThis as { [STASH]?: Credentials };
  if (socket && channel && token) {
    Object.defineProperty(slot, STASH, { value: { socket, channel, token }, configurable: true, enumerable: false, writable: false });
  }
  return slot[STASH];
}

function parseFrame(line: string): Frame | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const f = value as Record<string, unknown>;
  const id = typeof f.id === "number" && Number.isSafeInteger(f.id) ? f.id : undefined;
  switch (f.type) {
    case "welcome":
      return typeof f.version === "number" ? { type: "welcome", version: f.version } : undefined;
    case "call":
      return id !== undefined && typeof f.method === "string" ? { type: "call", id, method: f.method, params: f.params } : undefined;
    case "result":
      return id !== undefined ? { type: "result", id, result: f.result } : undefined;
    case "error":
      return id !== undefined && typeof f.message === "string" ? { type: "error", id, message: f.message } : undefined;
    case "notify":
      return typeof f.method === "string" ? { type: "notify", method: f.method, params: f.params } : undefined;
    default:
      return undefined;
  }
}

/** One connection to the server, for one session runtime of pi. */
class Connection {
  closed = false;
  private readonly socket: Socket;
  private readonly peer: Peer;
  private readonly reader = new LineReader(MAX_HELLO_BYTES);
  private queue: Frame[] | undefined = [];

  constructor(credentials: Credentials, handlers: ReadonlyMap<string, Handler>) {
    this.peer = new Peer({ send: (frame) => this.send(frame), handlers });
    this.socket = connect(credentials.socket);
    // Never what keeps pi running.
    this.socket.unref();
    this.socket.on("connect", () => {
      this.socket.write(encodeFrame({ type: "hello", version: PROTOCOL_VERSION, channel: credentials.channel, token: credentials.token }));
    });
    this.socket.on("data", (chunk: Buffer) => this.receive(chunk));
    this.socket.on("error", () => this.close());
    this.socket.on("close", () => this.close());
  }

  notify(method: string, params?: unknown): void {
    this.peer.notify(method, params);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.queue = undefined;
    this.peer.close();
    this.socket.destroy();
  }

  private send(frame: Frame): void {
    if (this.closed) return;
    if (!this.queue) {
      this.socket.write(encodeFrame(frame));
      return;
    }
    if (this.queue.length >= MAX_QUEUED_FRAMES) this.close();
    else this.queue.push(frame);
  }

  private receive(chunk: Buffer): void {
    const lines = this.reader.push(chunk);
    if (!lines) return this.close();
    for (const line of lines) {
      const frame = parseFrame(line);
      if (!frame) return this.close();
      if (this.queue) {
        // The first answer must be the welcome; anything else ends the channel.
        if (frame.type !== "welcome" || frame.version !== PROTOCOL_VERSION) return this.close();
        const queued = this.queue;
        this.queue = undefined;
        this.reader.maxBytes = MAX_FRAME_BYTES;
        for (const f of queued) this.socket.write(encodeFrame(f));
        continue;
      }
      this.peer.receive(frame);
    }
  }
}

export default function bridge(pi: BridgeApi): void {
  const credentials = takeCredentials(process.env);
  // pi started without Pi2Web: the bridge stays silent.
  if (!credentials) return;
  let ctx: BridgeContext | undefined;
  let connection: Connection | undefined;

  const session = (): BridgeContext => {
    if (!ctx) throw new Error("No session is active.");
    return ctx;
  };
  const handlers = new Map<string, Handler>([
    ["ping", () => ({ version: PROTOCOL_VERSION, pid: process.pid })],
    ["session", () => ({ sessionId: session().sessionManager.getSessionId(), sessionFile: session().sessionManager.getSessionFile() ?? null, cwd: session().cwd })],
    ["system_prompt", () => session().getSystemPrompt()],
  ]);

  pi.on("session_start", (event, c) => {
    ctx = c;
    try {
      if (!connection || connection.closed) connection = new Connection(credentials, handlers);
      connection.notify("session_start", { reason: event.reason, sessionId: c.sessionManager.getSessionId(), sessionFile: c.sessionManager.getSessionFile() ?? null });
    } catch {
      connection = undefined;
    }
  });
  // A replaced runtime (new, resume, fork, reload) connects again from its own session_start.
  pi.on("session_shutdown", () => {
    ctx = undefined;
    connection?.close();
    connection = undefined;
  });
}
