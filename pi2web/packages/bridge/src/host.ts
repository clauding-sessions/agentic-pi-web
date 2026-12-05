// The host's end of the bridge channel: the Pi2Web server's, and the remote
// runner's (packages/runner) for the pi it starts. One Unix socket in
// a private directory; every pi the server starts gets its own key (a file the
// bridge reads once and deletes) and may hold one connection with it. A
// connection is bound to its process and speaks only for that process's
// session: whatever comes over it is untrusted input from pi, its extensions
// and anything they ran (PLAN §8 E29).
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeError, Peer, type Handler } from "./channel.ts";
import { BRIDGE_PROTOCOL, ENV_KEY_FILE, ENV_SOCKET, HANDSHAKE_TIMEOUT_MS, KEY_PATTERN, TO_SERVER, type BridgeSession } from "./protocol.ts";
import { z } from "zod";

export { BridgeError } from "./channel.ts";

const HELLO = z.object({
  t: z.literal("hello"),
  v: z.number().int(),
  key: z.string().regex(KEY_PATTERN),
  pid: z.number().int().positive(),
  session: z.object({
    id: z.string().min(1).max(200),
    file: z.string().max(4096).optional(),
    cwd: z.string().max(4096),
    reason: z.string().max(40),
  }),
});

/** Sockets that have not said hello yet; more are turned away. */
const MAX_HANDSHAKES = 32;

export interface BridgeLog {
  warn(message: string): void;
}

/** A pi process's side of the bridge, as the server sees it. */
export class BridgeLink {
  /** Arguments and environment for the pi this link belongs to. */
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  private readonly keyFile: string;
  private readonly forget: () => void;
  private peer: Peer | undefined;
  private current: BridgeSession | undefined;
  private disposed = false;
  private readonly listeners = new Set<(connected: boolean) => void>();
  private readonly handlers = new Map<string, Handler>();
  private readonly eventListeners = new Set<(name: string, data: unknown) => void>();

  constructor(args: readonly string[], env: Record<string, string>, keyFile: string, forget: () => void) {
    this.args = args;
    this.env = env;
    this.keyFile = keyFile;
    this.forget = forget;
  }

  get connected(): boolean {
    return this.peer?.alive === true;
  }

  /** The session the bridge reported in its last hello. */
  get session(): BridgeSession | undefined {
    return this.connected ? this.current : undefined;
  }

  /** Sends a request to the bridge; the answer is checked against `schema`. Rejects with BridgeError when no bridge is connected. */
  async request<T>(method: string, params: unknown, schema: z.ZodType<T>, timeoutMs?: number): Promise<T> {
    const peer = this.peer;
    if (!peer?.alive) throw new BridgeError("closed", "The bridge is not connected.");
    const parsed = schema.safeParse(await peer.request(method, params, timeoutMs));
    if (!parsed.success) throw new BridgeError("bad_answer", "The bridge sent an unexpected answer.");
    return parsed.data;
  }

  /** Answers the bridge's requests of `method` (TO_SERVER), on this connection and any later one. Its params are untrusted input. */
  handle(method: string, handler: Handler): void {
    this.handlers.set(method, handler);
    this.peer?.handle(method, handler);
  }

  /** Sends an event to the bridge; false when none is connected or it could not be sent. */
  notify(name: string, data?: unknown): boolean {
    return this.peer?.alive === true && this.peer.notify(name, data);
  }

  /** The bridge's events, on this connection and any later one. Their data is untrusted input. */
  onEvent(listener: (name: string, data: unknown) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Called with true when a bridge connects, false when it goes away. */
  onChange(listener: (connected: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** True when a bridge connects within `timeoutMs`. */
  waitConnected(timeoutMs: number): Promise<boolean> {
    if (this.connected) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        off();
        resolve(false);
      }, timeoutMs);
      const off = this.onChange((connected) => {
        if (!connected) return;
        clearTimeout(timer);
        off();
        resolve(true);
      });
    });
  }

  /** The process ended: the key stops working and a leftover key file goes. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.forget();
    removeQuietly(this.keyFile);
    this.peer?.close();
    this.listeners.clear();
  }

  /** @internal BridgeHost: binds a connection that proved this link's key; `welcome` opens it before anyone hears of it. */
  attach(peer: Peer, session: BridgeSession, welcome: () => void): boolean {
    if (this.disposed || this.peer?.alive) return false;
    // Handlers before the welcome opens the channel, as on the bridge's side.
    peer.handle(TO_SERVER.ping, () => ({ pong: true }));
    for (const [method, handler] of this.handlers) peer.handle(method, handler);
    peer.onEvent((name, data) => {
      for (const listener of [...this.eventListeners]) listener(name, data);
    });
    welcome();
    this.peer = peer;
    this.current = session;
    peer.onClose(() => {
      if (this.peer !== peer) return;
      this.peer = undefined;
      this.emit(false);
    });
    this.emit(true);
    return true;
  }

  private emit(connected: boolean): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(connected);
      } catch {
        // a listener's failure is its own
      }
    }
  }
}

export interface BridgeHostOptions {
  log: BridgeLog;
  /** The extension pi loads; defaults to @pi2web/bridge's. */
  extensionPath?: string;
  /** Parent of the private socket directory; defaults to the system's. */
  dir?: string;
}

export class BridgeHost {
  private readonly dir: string;
  private readonly socketPath: string;
  private readonly server: Server;
  private readonly extensionPath: string;
  private readonly links = new Map<string, BridgeLink>();
  private readonly log: BridgeLog;
  private handshakes = 0;
  private closed = false;

  /** Listens at once: a pi started right after this finds the socket. */
  constructor(options: BridgeHostOptions) {
    this.log = options.log;
    this.extensionPath = options.extensionPath ?? fileURLToPath(new URL("./index.ts", import.meta.url));
    // mkdtemp makes the directory 0700: no other user reaches the socket or the keys.
    this.dir = mkdtempSync(join(options.dir ?? shortTmpdir(), "p2w-bridge-"));
    this.socketPath = join(this.dir, "s");
    this.server = createServer((socket) => this.accept(socket));
    this.server.on("error", () => this.log.warn("the bridge socket failed; sessions run without the bridge"));
    this.server.listen(this.socketPath);
  }

  /** A key for one pi process: pass `args` and `env` to it, and dispose() the link when it ends. Undefined when no key file could be written: that pi runs without the bridge. */
  issue(): BridgeLink | undefined {
    if (this.closed) return undefined;
    const key = randomBytes(32).toString("hex");
    const id = hash(key);
    const keyFile = join(this.dir, `k-${randomBytes(12).toString("hex")}`);
    try {
      writeFileSync(keyFile, key, { mode: 0o600, flag: "wx" });
    } catch {
      this.log.warn("could not write a bridge key; a pi process runs without the bridge");
      return undefined;
    }
    const link = new BridgeLink(["--extension", this.extensionPath], { [ENV_SOCKET]: this.socketPath, [ENV_KEY_FILE]: keyFile }, keyFile, () => this.links.delete(id));
    this.links.set(id, link);
    return link;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const link of [...this.links.values()]) link.dispose();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    rmSync(this.dir, { recursive: true, force: true });
  }

  private accept(socket: Socket): void {
    if (this.closed || this.handshakes >= MAX_HANDSHAKES) {
      socket.destroy();
      return;
    }
    this.handshakes++;
    const peer = new Peer(socket);
    void this.handshake(peer).finally(() => this.handshakes--);
  }

  private async handshake(peer: Peer): Promise<void> {
    const refuse = (reason: string) => {
      peer.send({ t: "refused", reason });
      peer.close();
    };
    let frame: unknown;
    try {
      frame = await peer.expect(HANDSHAKE_TIMEOUT_MS);
    } catch {
      peer.close();
      return;
    }
    const hello = HELLO.safeParse(frame);
    if (!hello.success) return refuse("bad hello");
    if (hello.data.v !== BRIDGE_PROTOCOL) return refuse("protocol version");
    const link = this.links.get(hash(hello.data.key));
    // An unknown key and a second connection for a key look the same from outside.
    const welcome = () => {
      peer.send({ t: "welcome", v: BRIDGE_PROTOCOL });
      peer.open();
    };
    if (!link?.attach(peer, hello.data.session, welcome)) {
      this.log.warn("a bridge connection with an unknown or busy key was refused");
      refuse("unknown key");
    }
  }
}

function hash(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** A Unix socket path is limited to about 104 bytes (macOS); a long TMPDIR falls back to /tmp. */
function shortTmpdir(): string {
  const dir = tmpdir();
  return dir.length <= 60 ? dir : "/tmp";
}

function removeQuietly(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // read and deleted by the bridge already
  }
}
