// The server end of the bridge channel (T7.1, PLAN §8 E29). One Unix socket
// in a private folder (0700: only this user can connect at all); each pi
// process gets its own random secret, which says which process a connection
// speaks for. What a bridge sends is as trusted as its pi's RPC output, no
// more: every extension in that pi could send it.
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeError, Channel, PROTOCOL_VERSION, SOCKET_ENV, TOKEN_ENV, type EventListener } from "./protocol.ts";

/** The extension file pi loads (`--extension`). */
export const BRIDGE_EXTENSION = fileURLToPath(new URL("./extension.ts", import.meta.url));

/** Connections at once; each pi holds one, so this is far above the process limit. */
const MAX_CONNECTIONS = 256;

const digest = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/** One pi process's side of the channel, as the server sees it. Outlives reconnects: pi reconnects when it replaces the session. */
export class BridgeLink {
  readonly label: string;
  private channel: Channel | undefined;
  private disposed = false;
  private readonly listeners = new Set<EventListener>();
  private readonly waiters = new Set<() => void>();
  private readonly revoke: () => void;

  constructor(label: string, revoke: () => void) {
    this.label = label;
    this.revoke = revoke;
  }

  get connected(): boolean {
    return this.channel?.isOpen === true;
  }

  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown> {
    const channel = this.channel;
    if (!channel?.isOpen) return Promise.reject(new BridgeError("bridge not connected"));
    return channel.request(method, params, timeoutMs);
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** True once the bridge is connected; false when it is not within `timeoutMs`. */
  waitConnected(timeoutMs: number): Promise<boolean> {
    if (this.connected) return Promise.resolve(true);
    if (this.disposed) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve(this.connected);
      };
      const timer = setTimeout(done, timeoutMs).unref();
      this.waiters.add(done);
    });
  }

  /** For BridgeHost: the welcomed channel of this process; false when one is connected already. */
  attach(channel: Channel): boolean {
    if (this.disposed || this.connected) return false;
    this.channel = channel;
    channel.onEvent((name, data) => {
      for (const listener of this.listeners) listener(name, data);
    });
    void channel.closed.then(() => {
      if (this.channel === channel) this.channel = undefined;
    });
    for (const waiter of [...this.waiters]) waiter();
    return true;
  }

  /** The process is gone: its secret stops working and its channel closes. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.revoke();
    this.channel?.close();
    this.channel = undefined;
    for (const waiter of [...this.waiters]) waiter();
  }
}

export interface BridgeLaunch {
  /** Arguments for pi, before the session's own. */
  args: string[];
  /** Variables for pi's environment; the bridge removes them before any tool runs. */
  env: Record<string, string>;
  link: BridgeLink;
}

export interface BridgeLog {
  warn(message: string): void;
}

export class BridgeHost {
  readonly socketPath: string;
  private readonly dir: string;
  private readonly server: Server;
  private readonly log: BridgeLog;
  private readonly links = new Map<string, BridgeLink>();
  private readonly sockets = new Set<Socket>();
  private closing = false;

  private constructor(dir: string, log: BridgeLog) {
    this.dir = dir;
    this.socketPath = join(dir, "bridge.sock");
    this.log = log;
    this.server = createServer((socket) => void this.accept(socket));
  }

  /** Listens on a new socket in a private temporary folder. Short path: Unix sockets allow ~100 bytes. */
  static async start(log: BridgeLog): Promise<BridgeHost> {
    const dir = await mkdtemp(join(tmpdir(), "p2w-"));
    await chmod(dir, 0o700);
    const host = new BridgeHost(dir, log);
    await new Promise<void>((resolve, reject) => {
      host.server.once("error", reject);
      host.server.listen(host.socketPath, () => {
        host.server.off("error", reject);
        resolve();
      });
    });
    return host;
  }

  /** A new secret for a pi process about to start. */
  launch(label: string): BridgeLaunch {
    const token = randomBytes(32).toString("hex");
    const key = digest(token);
    const link = new BridgeLink(label, () => this.links.delete(key));
    this.links.set(key, link);
    return { args: ["--extension", BRIDGE_EXTENSION], env: { [SOCKET_ENV]: this.socketPath, [TOKEN_ENV]: token }, link };
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const link of [...this.links.values()]) link.dispose();
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await rm(this.dir, { recursive: true, force: true });
  }

  private async accept(socket: Socket): Promise<void> {
    if (this.closing || this.sockets.size >= MAX_CONNECTIONS) return void socket.destroy();
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
    const channel = new Channel(socket);
    const refuse = (reason: string) => {
      this.log.warn(`bridge connection refused: ${reason}`);
      channel.send({ type: "refused", reason });
      socket.end();
      // A peer that keeps its end open is not waited for.
      setTimeout(() => channel.close(), 1_000).unref();
    };
    let hello;
    try {
      hello = await channel.firstFrame();
    } catch {
      return;
    }
    if (hello.type !== "hello") return refuse("expected hello");
    if (hello.protocol !== PROTOCOL_VERSION) return refuse(`protocol ${PROTOCOL_VERSION} required`);
    const link = this.links.get(digest(hello.token));
    if (!link) return refuse("unknown token");
    if (link.connected) return refuse("already connected");
    // Welcome first: the first record the bridge reads must be the answer to its hello.
    channel.send({ type: "welcome", protocol: PROTOCOL_VERSION });
    channel.establish();
    link.attach(channel);
  }
}
