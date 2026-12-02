// The server's end of the bridge channel (PLAN §8 E29). One Unix socket in a
// private folder; every pi process gets its own random token (a BridgeSlot),
// handed to that process alone through its environment. A connection counts
// only after a `hello` naming a live slot's token; anything else, or nothing
// within a few seconds, closes it. A slot takes one connection at a time and
// ends with its process.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIDGE_EXTENSION_PATH, BRIDGE_PROTOCOL, BRIDGE_SOCKET_ENV, BRIDGE_TOKEN_ENV, BridgeError, Peer, type BridgeSessionInfo } from "@pi2web/bridge";
import { z } from "zod";
import { BridgeCommands } from "./bridge-command.ts";

const HELLO_TIMEOUT_MS = 5_000;
const MAX_UNAUTHENTICATED = 16;
/** How long a request waits for a process whose bridge has not connected yet. */
const CONNECT_WAIT_MS = 5_000;

const SessionInfoSchema = z.object({
  reason: z.string().max(32),
  sessionId: z.string().min(1).max(200),
  sessionFile: z.string().max(4096).nullable(),
  cwd: z.string().max(4096),
  command: z.string().max(100).optional(),
});
const HelloSchema = z.object({ token: z.string().min(1).max(200), protocol: z.number().int(), pid: z.number().int(), session: SessionInfoSchema });

export type { BridgeSessionInfo } from "@pi2web/bridge";

export interface BridgeLogger {
  warn(message: string): void;
}

type SlotNote = (event: string, data: unknown) => void;
/** Answers a request the bridge of `slot` sends (e.g. a tool approval); params are untrusted. */
export type BridgeMethod = (slot: BridgeSlot, params: unknown) => unknown;

/** One pi process's end of the channel. */
export class BridgeSlot {
  /** For the process: where to connect and how to authenticate (set only in its environment). */
  readonly env: Readonly<Record<string, string>>;
  readonly key: string;
  /** The session pi last reported (hello, then every `session` note). */
  session: BridgeSessionInfo | undefined;
  private peer: Peer | undefined;
  private waiters = new Set<() => void>();
  private readonly listeners = new Set<SlotNote>();
  private disposed = false;
  private readonly onDispose: () => void;

  constructor(socketPath: string, token: string, key: string, onDispose: () => void) {
    this.env = { [BRIDGE_SOCKET_ENV]: socketPath, [BRIDGE_TOKEN_ENV]: token };
    this.key = key;
    this.onDispose = onDispose;
  }

  get connected(): boolean {
    return this.peer !== undefined && !this.peer.closed;
  }

  /** Asks the bridge; waits briefly for a bridge that has not connected yet. */
  async request(method: string, params?: unknown, options: { timeoutMs?: number; connectWaitMs?: number } = {}): Promise<unknown> {
    const peer = await this.connection(options.connectWaitMs ?? CONNECT_WAIT_MS);
    return peer.request(method, params, { timeoutMs: options.timeoutMs });
  }

  /** Notes from the bridge (`session` when pi switched sessions, and more per task). */
  onNote(listener: SlotNote): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The process ended: the token stops working and the channel closes. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.peer?.close();
    this.peer = undefined;
    this.wake();
    this.listeners.clear();
    this.onDispose();
  }

  /** @internal BridgeHub: a connection that said hello with this slot's token. */
  attach(peer: Peer, session: BridgeSessionInfo): boolean {
    if (this.disposed || this.connected) return false;
    this.peer = peer;
    this.session = session;
    peer.onNote((event, data) => {
      if (event === "session") {
        const info = SessionInfoSchema.safeParse(data);
        if (!info.success) return;
        this.session = info.data;
      }
      for (const listener of this.listeners) listener(event, event === "session" ? this.session : data);
    });
    peer.onClose(() => {
      if (this.peer === peer) this.peer = undefined;
    });
    this.wake();
    return true;
  }

  private connection(waitMs: number): Promise<Peer> {
    if (this.peer && !this.peer.closed) return Promise.resolve(this.peer);
    if (this.disposed || waitMs <= 0) return Promise.reject(new BridgeError("The bridge is not connected."));
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        if (this.peer && !this.peer.closed) resolve(this.peer);
        else reject(new BridgeError("The bridge is not connected."));
      };
      const timer = setTimeout(done, waitMs);
      timer.unref();
      this.waiters.add(done);
    });
  }

  private wake(): void {
    const waiters = [...this.waiters];
    this.waiters.clear();
    for (const waiter of waiters) waiter();
  }
}

const hash = (token: string): Buffer => createHash("sha256").update(token).digest();

export class BridgeHub {
  readonly extensionPath = BRIDGE_EXTENSION_PATH;
  readonly socketPath: string;
  private readonly server: Server;
  private readonly dir: string;
  private readonly log: BridgeLogger;
  private readonly slots = new Map<string, BridgeSlot>();
  private readonly methods = new Map<string, BridgeMethod>();
  private readonly sockets = new Set<Socket>();
  /** Connections past their hello, with their slot. */
  private readonly peers = new Map<Peer, BridgeSlot>();
  private unauthenticated = 0;
  private readonly helloTimeoutMs: number;
  /** Work run inside the bridge's hidden command (bridge-command.ts). */
  readonly commands: BridgeCommands;

  private constructor(server: Server, dir: string, socketPath: string, log: BridgeLogger, helloTimeoutMs: number) {
    this.server = server;
    this.dir = dir;
    this.socketPath = socketPath;
    this.log = log;
    this.helloTimeoutMs = helloTimeoutMs;
    this.commands = new BridgeCommands((method, handler) => this.handle(method, handler));
  }

  /**
   * Listens in a fresh private folder (`0700`, socket `0600`) under the
   * system's temporary folder: short enough for a socket path on macOS (104 bytes).
   */
  static async start(log: BridgeLogger, options: { parent?: string; helloTimeoutMs?: number } = {}): Promise<BridgeHub> {
    const dir = await mkdtemp(join(options.parent ?? tmpdir(), "p2w-bridge-"));
    await chmod(dir, 0o700);
    const socketPath = join(dir, "bridge.sock");
    const server = createServer();
    const hub = new BridgeHub(server, dir, socketPath, log, options.helloTimeoutMs ?? HELLO_TIMEOUT_MS);
    server.on("connection", (socket) => hub.accept(socket));
    server.maxConnections = 1_000;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    await chmod(socketPath, 0o600);
    return hub;
  }

  /** A slot for one pi process: its token is valid until `dispose()`. */
  register(): BridgeSlot {
    const token = randomBytes(32).toString("base64url");
    const key = hash(token).toString("hex");
    const slot = new BridgeSlot(this.socketPath, token, key, () => this.slots.delete(key));
    this.slots.set(key, slot);
    return slot;
  }

  /** Answers `method` for every authenticated bridge; the handler validates its params. */
  handle(method: string, handler: BridgeMethod): void {
    this.methods.set(method, handler);
    for (const [peer, slot] of this.peers) peer.handle(method, (params) => handler(slot, params));
  }

  async close(): Promise<void> {
    for (const slot of [...this.slots.values()]) slot.dispose();
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await rm(this.dir, { recursive: true, force: true });
  }

  private accept(socket: Socket): void {
    if (this.unauthenticated >= MAX_UNAUTHENTICATED) {
      socket.destroy();
      return;
    }
    this.unauthenticated++;
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
    const peer = new Peer(socket);
    let pending = true;
    const settle = () => {
      if (!pending) return;
      pending = false;
      this.unauthenticated--;
      clearTimeout(timer);
    };
    const timer = setTimeout(() => peer.close(), this.helloTimeoutMs);
    peer.onClose(settle);
    peer.handle("hello", (params) => {
      const hello = pending ? this.authenticate(params) : undefined;
      if (!hello || !hello.slot.attach(peer, hello.session)) {
        // Answer nothing useful and hang up: a wrong token learns nothing.
        setImmediate(() => peer.close());
        throw new BridgeError("Refused.");
      }
      settle();
      const { slot } = hello;
      this.peers.set(peer, slot);
      peer.onClose(() => this.peers.delete(peer));
      for (const [method, handler] of this.methods) peer.handle(method, (p) => handler(slot, p));
      peer.handle("hello", () => {
        throw new BridgeError("Already connected.");
      });
      return { ok: true };
    });
  }

  private authenticate(params: unknown): { slot: BridgeSlot; session: BridgeSessionInfo } | undefined {
    const hello = HelloSchema.safeParse(params);
    if (!hello.success) return undefined;
    if (hello.data.protocol !== BRIDGE_PROTOCOL) {
      this.log.warn(`a bridge with protocol ${hello.data.protocol} connected; this server speaks ${BRIDGE_PROTOCOL}`);
      return undefined;
    }
    const digest = hash(hello.data.token);
    const slot = this.slots.get(digest.toString("hex"));
    // The map lookup found it by digest; compare once more in constant time.
    if (!slot || !timingSafeEqual(Buffer.from(slot.key, "hex"), digest)) return undefined;
    return { slot, session: hello.data.session };
  }
}
