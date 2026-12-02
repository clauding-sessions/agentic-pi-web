// The server's end of the bridge channel (packages/bridge, PLAN §8 E29): one
// Unix socket in a private directory, and per pi process a secret that the
// process's bridge extension must present first. A connection is bound to
// the process whose secret it showed, and to nothing else.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { BRIDGE_ENV, BRIDGE_PROTOCOL, BridgeError, Peer, readFrames, writeFrame, type Frame, type RequestHandler } from "@pi2web/bridge/wire";

export { BridgeError } from "@pi2web/bridge/wire";

/** The bridge extension pi loads (`--extension`). */
export const BRIDGE_EXTENSION = fileURLToPath(import.meta.resolve("@pi2web/bridge"));

const Id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const Name = z.string().min(1).max(64);
const FrameSchema = z.union([
  z.object({ t: z.literal("hello"), v: z.literal(BRIDGE_PROTOCOL), token: z.string().max(128), pid: z.number().int() }),
  z.object({ t: z.literal("req"), id: Id, method: Name, params: z.unknown().optional() }),
  z.object({ t: z.literal("res"), id: Id, ok: z.literal(true), result: z.unknown().optional() }),
  z.object({ t: z.literal("res"), id: Id, ok: z.literal(false), error: z.string().max(500) }),
  z.object({ t: z.literal("evt"), name: Name, data: z.unknown().optional() }),
]);
const parseFrame = (value: unknown): Frame | undefined => FrameSchema.safeParse(value).data as Frame | undefined;

const digest = (token: string): string => createHash("sha256").update(token).digest("hex");

/** One pi process's end on the server: requests to its bridge, events and requests from it. */
export class BridgeLink {
  private peer: Peer | undefined;
  private readonly handlers = new Map<string, RequestHandler>();
  private readonly listeners = new Set<(name: string, data: unknown) => void>();
  private waiters = new Set<() => void>();
  private disposed = false;
  private readonly release: () => void;

  constructor(release: () => void) {
    this.release = release;
  }

  get connected(): boolean {
    return this.peer?.open === true;
  }

  /** Answers the bridge's requests for `method`; `params` is untrusted, check it. */
  handle(method: string, handler: RequestHandler): void {
    this.handlers.set(method, handler);
  }

  onEvent(listener: (name: string, data: unknown) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Asks the bridge and checks its answer. Waits `connectMs` for the bridge
   * to connect (pi reloading its extensions); fails with a BridgeError.
   */
  async request<T>(method: string, params: unknown, schema: z.ZodType<T>, options: { timeoutMs?: number; connectMs?: number } = {}): Promise<T> {
    if (!this.connected) await this.waitConnected(options.connectMs ?? 2_000);
    const peer = this.peer;
    if (!peer?.open) throw new BridgeError("The bridge is not connected.");
    const parsed = schema.safeParse(await peer.request(method, params, options.timeoutMs));
    if (!parsed.success) throw new BridgeError("The bridge answered in an unexpected form.");
    return parsed.data;
  }

  /** The process ended: forget its secret, close its connection. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.release();
    this.peer?.close();
    this.wake();
  }

  /** A connection showed this link's secret. The newest one wins (pi reconnects after a reload). */
  attach(socket: Socket): Peer {
    this.peer?.close();
    const peer = new Peer(socket, this.handlers);
    peer.onEvent((name, data) => {
      for (const listener of this.listeners) listener(name, data);
    });
    this.peer = peer;
    this.wake();
    return peer;
  }

  private waitConnected(ms: number): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.waiters.add(done);
    });
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = new Set();
    for (const done of waiters) done();
  }
}

/** What a pi process starts with to reach the server: given to ProcessManager. */
export interface BridgeLaunch {
  args: readonly string[];
  env: Record<string, string>;
  link: BridgeLink;
}

export interface BridgeHubOptions {
  log: { warn(message: string): void };
  extensionPath?: string;
  helloTimeoutMs?: number;
  /** Largest message from a bridge (a system prompt with big context files). */
  maxLineBytes?: number;
}

const MAX_UNAUTHENTICATED = 32;
// sun_path holds 104 bytes on macOS, 108 on Linux.
const MAX_SOCKET_PATH = 100;

export class BridgeHub {
  private readonly links = new Map<string, BridgeLink>();
  private readonly sockets = new Set<Socket>();
  private unauthenticated = 0;
  private closed = false;
  private readonly options: BridgeHubOptions;
  readonly dir: string;
  readonly socketPath: string;
  private readonly server: Server;

  /** Ready once `listening` resolves; Node binds a Unix socket at once, so pi started right after can connect. */
  readonly listening: Promise<void>;

  /** Listens in a new private directory (mkdtemp: 0700, only this user reaches the socket). */
  constructor(options: BridgeHubOptions) {
    this.options = options;
    this.dir = mkdtempSync(join(tmpdir(), "p2w-bridge-"));
    this.socketPath = join(this.dir, "s");
    if (Buffer.byteLength(this.socketPath) > MAX_SOCKET_PATH) {
      rmSync(this.dir, { recursive: true, force: true });
      throw new Error(`The temporary directory path is too long for a socket: ${this.dir}`);
    }
    this.server = createServer((socket) => this.accept(socket));
    this.listening = new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.socketPath, () => resolve());
    });
    this.listening.catch(() => {
      this.closed = true;
      rmSync(this.dir, { recursive: true, force: true });
    });
  }

  static async start(options: BridgeHubOptions): Promise<BridgeHub> {
    const hub = new BridgeHub(options);
    await hub.listening;
    return hub;
  }

  /** A new secret for one pi process, handed over in a file only this user can read. */
  launch(): BridgeLaunch {
    if (this.closed) throw new BridgeError("The bridge is closed.");
    const token = randomBytes(32).toString("base64url");
    const key = digest(token);
    const file = join(this.dir, `${randomBytes(12).toString("hex")}.json`);
    writeFileSync(file, JSON.stringify({ v: BRIDGE_PROTOCOL, socket: this.socketPath, token }), { flag: "wx", mode: 0o600 });
    const link = new BridgeLink(() => {
      this.links.delete(key);
      removeFile(file);
    });
    this.links.set(key, link);
    return { args: ["--extension", this.options.extensionPath ?? BRIDGE_EXTENSION], env: { [BRIDGE_ENV]: file }, link };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const link of [...this.links.values()]) link.dispose();
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    rmSync(this.dir, { recursive: true, force: true });
  }

  private accept(socket: Socket): void {
    if (this.closed || this.unauthenticated >= MAX_UNAUTHENTICATED) return void socket.destroy();
    this.unauthenticated++;
    this.sockets.add(socket);
    let peer: Peer | undefined;
    const timer = setTimeout(() => socket.destroy(), this.options.helloTimeoutMs ?? 5_000);
    const settle = () => {
      if (peer) return;
      clearTimeout(timer);
      this.unauthenticated--;
    };
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      settle();
      this.sockets.delete(socket);
    });
    // Before the secret, only a hello fits.
    const limit = () => (peer ? (this.options.maxLineBytes ?? 32 * 1024 * 1024) : 4096);
    readFrames(socket, limit, parseFrame, (frame) => {
      if (peer) return peer.receive(frame);
      const link = frame.t === "hello" ? this.links.get(digest(frame.token)) : undefined;
      if (!link) {
        this.options.log.warn("bridge: refused a connection without a valid secret");
        return void socket.destroy();
      }
      settle();
      peer = link.attach(socket);
      writeFrame(socket, { t: "welcome", v: BRIDGE_PROTOCOL });
    });
  }
}

function removeFile(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // The bridge deleted it after reading it.
  }
}
