// The server end of the bridge channel. One Unix socket in a private folder
// (0700) for all pi processes; each process gets its own random token in its
// environment (`issue`), and a connection speaks for the process whose token
// its hello names, never for another. Nothing on the socket is trusted before
// that, and only a few KiB are read until then.
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EVENTS, RESULTS, parseBridgeFrame, parseHello } from "./host-schemas.ts";
import { BridgeError, Peer } from "./peer.ts";
import { BRIDGE_PROTOCOL, ENV_SOCKET, ENV_TOKEN, MAX_FRAME_BYTES, MAX_HELLO_BYTES, type BridgeEvents, type BridgeMethods, type Frame } from "./protocol.ts";

export interface BridgeHostOptions {
  log: { warn(message: string): void };
  /** Where the socket's folder is created; the system temp folder by default. */
  parentDir?: string;
  helloTimeoutMs?: number;
  /** Connections that have not said hello yet, at most. */
  maxUnauthenticated?: number;
}

/** Answers a request of a bridge (`host.handle`). */
export type HostHandler = (link: BridgeLink, params: unknown) => unknown;

export type BridgeEvent = { [E in keyof BridgeEvents]: { event: E; data: BridgeEvents[E] } }[keyof BridgeEvents];

/** Unix socket paths are limited to 104 bytes on macOS, 108 on Linux. */
const MAX_SOCKET_PATH = 100;

export class BridgeHost {
  /** The file pi loads with `--extension`. */
  readonly extensionPath = fileURLToPath(new URL("./extension.ts", import.meta.url));
  readonly socketPath: string;

  private readonly server: Server;
  private readonly dir: string;
  private readonly options: BridgeHostOptions;
  /** By the token's SHA-256: the lookup's timing says nothing about the token. */
  private readonly links = new Map<string, BridgeLink>();
  readonly handlers = new Map<string, HostHandler>();
  private unauthenticated = 0;
  private closed = false;

  static async listen(options: BridgeHostOptions): Promise<BridgeHost> {
    const dir = await mkdtemp(join(options.parentDir ?? tmpdir(), "p2w-bridge-"));
    const socketPath = join(dir, "bridge.sock");
    try {
      if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH) throw new BridgeError("The bridge socket path is too long; set TMPDIR to a shorter folder.");
      const server = createServer();
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, () => {
          server.off("error", reject);
          resolve();
        });
      });
      return new BridgeHost(server, dir, socketPath, options);
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  private constructor(server: Server, dir: string, socketPath: string, options: BridgeHostOptions) {
    this.server = server;
    this.dir = dir;
    this.socketPath = socketPath;
    this.options = options;
    server.on("connection", (socket) => this.accept(socket));
    server.on("error", () => this.options.log.warn("the bridge socket failed"));
  }

  /** A token for one pi process; pass `link.env` into its environment and revoke the link when it ends. */
  issue(label: string): BridgeLink {
    const token = randomBytes(32).toString("base64url");
    const key = digest(token);
    const link = new BridgeLink(this, label, { [ENV_SOCKET]: this.socketPath, [ENV_TOKEN]: token }, () => this.links.delete(key));
    this.links.set(key, link);
    return link;
  }

  /** Answers the bridges' requests for `method`. */
  handle(method: string, handler: HostHandler): void {
    this.handlers.set(method, handler);
    for (const link of this.links.values()) link.refreshHandlers();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const link of [...this.links.values()]) link.revoke();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await rm(this.dir, { recursive: true, force: true });
  }

  private accept(socket: Socket): void {
    if (this.closed || this.unauthenticated >= (this.options.maxUnauthenticated ?? 16)) {
      socket.destroy();
      return;
    }
    this.unauthenticated++;
    let waiting = true;
    const done = () => {
      if (!waiting) return;
      waiting = false;
      this.unauthenticated--;
      clearTimeout(timer);
    };
    const peer = new Peer(socket, { parse: parseHello, maxFrameBytes: MAX_HELLO_BYTES, idPrefix: "s" });
    const timer = setTimeout(() => peer.close("no hello"), this.options.helloTimeoutMs ?? 5_000);
    timer.unref();
    peer.onClose = done;
    peer.onFrame = (frame) => {
      done();
      const link = frame.type === "hello" ? this.links.get(digest(frame.token)) : undefined;
      if (!link || !link.accepts()) {
        this.options.log.warn("refused a bridge connection with an unknown or used token");
        peer.close();
        return;
      }
      peer.parse = parseBridgeFrame;
      peer.setMaxFrameBytes(MAX_FRAME_BYTES);
      link.attach(peer, (reason) => this.options.log.warn(`bridge of ${link.label}: ${reason}`));
      peer.send({ type: "welcome", protocol: BRIDGE_PROTOCOL });
    };
  }
}

export type BridgeLinkState = "waiting" | "connected" | "closed";

/** One pi process's side of the channel, from before pi starts until it ends. */
export class BridgeLink {
  readonly label: string;
  /** For the pi process's environment. */
  readonly env: Readonly<Record<string, string>>;
  /** What the bridge last said about pi's session (the `session` event). */
  session: BridgeEvents["session"] | undefined;

  private readonly host: BridgeHost;
  private readonly forget: () => void;
  private readonly listeners = new Set<(event: BridgeEvent) => void>();
  private readonly waiters = new Set<() => void>();
  private peer: Peer | undefined;
  private revoked = false;

  constructor(host: BridgeHost, label: string, env: Record<string, string>, forget: () => void) {
    this.host = host;
    this.label = label;
    this.env = env;
    this.forget = forget;
  }

  get state(): BridgeLinkState {
    return this.revoked ? "closed" : this.peer ? "connected" : "waiting";
  }

  /** One connection at a time; after it ends, the same process may connect again. */
  accepts(): boolean {
    return !this.revoked && this.peer === undefined;
  }

  attach(peer: Peer, warn: (reason: string) => void): void {
    this.peer = peer;
    peer.onFrame = (frame) => this.receive(frame, warn);
    peer.onClose = (reason) => {
      if (reason) warn(`closed (${reason})`);
      if (this.peer === peer) this.peer = undefined;
    };
    this.refreshHandlers();
    for (const wake of this.waiters) wake();
  }

  refreshHandlers(): void {
    for (const [method, handler] of this.host.handlers) this.peer?.handle(method, (params) => handler(this, params));
  }

  /** Asks the bridge; waits for it to connect within the same deadline. The answer is checked before it is returned. */
  async request<M extends keyof BridgeMethods>(method: M, params: BridgeMethods[M]["params"], options: { timeoutMs?: number } = {}): Promise<BridgeMethods[M]["result"]> {
    const timeoutMs = options.timeoutMs ?? 10_000;
    const deadline = Date.now() + timeoutMs;
    const peer = await this.connected(timeoutMs);
    const result = RESULTS[method].safeParse(await peer.request(method, params, Math.max(1, deadline - Date.now())));
    if (!result.success) throw new BridgeError(`The bridge sent an invalid answer to ${method}.`);
    return result.data;
  }

  onEvent(listener: (event: BridgeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The process ended: its token stops working and its connection closes. */
  revoke(): void {
    if (this.revoked) return;
    this.revoked = true;
    this.forget();
    this.peer?.close();
    this.peer = undefined;
    for (const wake of this.waiters) wake();
  }

  private connected(timeoutMs: number): Promise<Peer> {
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        if (this.revoked) reject(new BridgeError("The bridge is closed."));
        else if (this.peer && !this.peer.isClosed) resolve(this.peer);
        else return false;
        return true;
      };
      if (check()) return;
      const timer = setTimeout(() => {
        this.waiters.delete(wake);
        reject(new BridgeError("The bridge did not connect in time."));
      }, timeoutMs);
      timer.unref();
      const wake = () => {
        if (!check()) return;
        clearTimeout(timer);
        this.waiters.delete(wake);
      };
      this.waiters.add(wake);
    });
  }

  private receive(frame: Frame, warn: (reason: string) => void): void {
    if (frame.type !== "event") return;
    const schema = (EVENTS as Record<string, (typeof EVENTS)[keyof typeof EVENTS] | undefined>)[frame.event];
    const data = schema?.safeParse(frame.data);
    if (!data?.success) {
      warn(`ignored an invalid event`);
      return;
    }
    const event = { event: frame.event, data: data.data } as BridgeEvent;
    if (event.event === "session") this.session = event.data;
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        warn("an event listener failed");
      }
    }
  }
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
