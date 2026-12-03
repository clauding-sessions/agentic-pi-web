// The server end of the bridge channel. One Unix socket for the whole server,
// in a fresh private directory; one BridgeLink per pi process, which owns a
// one-time token. The first connection that presents the token becomes that
// process's bridge; the token is then spent, and a lost connection is not
// replaced (see PLAN §8 E29).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { JsonlDecoder } from "@pi2web/pi-rpc";
import { BRIDGE_PROTOCOL, ENV_SOCKET, ENV_TOKEN, MAX_BRIDGE_LINE_BYTES, MAX_HELLO_BYTES, type BridgeMethod, type ServerToBridge } from "./protocol.ts";
import { AuthProvidersResultSchema, BridgeLineSchema, HelloSchema, PingResultSchema, SystemPromptResultSchema, UsageAnswerSchema, type ProviderInfo, type SessionInfo, type UsageAnswer } from "./schemas.ts";

/** The extension pi loads with `--extension`. */
export const BRIDGE_EXTENSION_PATH = fileURLToPath(new URL("./extension.ts", import.meta.url));

export interface BridgeLogger {
  warn(message: string): void;
}

export interface BridgeHubOptions {
  log: BridgeLogger;
  /** A connection that has not said hello by then is closed. */
  helloTimeoutMs?: number;
  /** Where the private socket directory is made; the system's temp directory by default. */
  parentDir?: string;
}

export class BridgeError extends Error {
  override name = "BridgeError";
}

const SOCKET_NAME = "bridge.sock";
// sun_path holds 104 bytes on macOS, 108 on Linux.
const MAX_SOCKET_PATH = 100;
const MAX_UNAUTHENTICATED = 32;
const MAX_OUTSTANDING = 64;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

const digest = (value: string): Buffer => createHash("sha256").update(value).digest();

interface Pending {
  resolve(data: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

/** One pi process's side of the channel, from before pi starts until it exits. */
export class BridgeLink {
  /** Environment for this pi only (never in the shared child environment). */
  readonly env: Readonly<Record<string, string>>;
  readonly args: readonly string[] = ["--extension", BRIDGE_EXTENSION_PATH];
  /** The session pi reported last (session_start: startup, reload, new, resume, fork). */
  session: SessionInfo | undefined;
  private readonly secret: Buffer;
  private readonly onDispose: () => void;
  private socket: Socket | undefined;
  private spent = false;
  private disposed = false;
  private nextId = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly sessionListeners = new Set<(session: SessionInfo) => void>();

  constructor(socketPath: string, id: string, secret: string, onDispose: () => void) {
    this.env = { [ENV_SOCKET]: socketPath, [ENV_TOKEN]: `${id}.${secret}` };
    this.secret = digest(secret);
    this.onDispose = onDispose;
  }

  get connected(): boolean {
    return this.socket !== undefined && !this.socket.destroyed;
  }

  onSession(listener: (session: SessionInfo) => void): () => void {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  }

  /** The id of the session pi serves, asked through the bridge. */
  async ping(timeoutMs?: number): Promise<string> {
    return PingResultSchema.parse(await this.request("ping", undefined, timeoutMs)).sessionId;
  }

  /** pi's current system prompt (ctx.getSystemPrompt()). */
  async systemPrompt(timeoutMs?: number): Promise<string> {
    return SystemPromptResultSchema.parse(await this.request("get_system_prompt", undefined, timeoutMs)).systemPrompt;
  }

  /** The providers pi composed, with their sign-in methods and status; `ids` adds providers the registry lists no model for. */
  async authProviders(ids: readonly string[], timeoutMs?: number): Promise<ProviderInfo[]> {
    return AuthProvidersResultSchema.parse(await this.request("get_auth_providers", { ids: [...ids] }, timeoutMs)).providers;
  }

  /** A provider's usage answer, asked by pi with its own credential (only on the provider's origin). */
  async providerUsage(query: { providerId: string; url: string; keyPrefixUrl?: { prefix: string; url: string } }): Promise<UsageAnswer> {
    return UsageAnswerSchema.parse(await this.request("query_provider_usage", query, 20_000));
  }

  request(method: BridgeMethod, params?: Record<string, unknown>, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.destroyed) return Promise.reject(new BridgeError("The bridge is not connected."));
    if (this.pending.size >= MAX_OUTSTANDING) return Promise.reject(new BridgeError("Too many bridge requests."));
    const id = `r${++this.nextId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError("The bridge did not answer in time."));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      send(socket, { type: "request", id, method, ...(params ? { params } : {}) });
    });
  }

  /** pi exited: the token stops working and the connection closes. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onDispose();
    this.socket?.destroy();
    this.failPending();
  }

  /** @internal The hub found this link's id in a hello: true when the secret matches and was not used yet. */
  claim(secret: string, socket: Socket): boolean {
    if (this.spent || this.disposed || !timingSafeEqual(digest(secret), this.secret)) return false;
    this.spent = true;
    this.socket = socket;
    socket.once("close", () => {
      if (this.socket === socket) this.socket = undefined;
      this.failPending();
    });
    return true;
  }

  /** @internal A line from the bridge after its hello. */
  receive(message: unknown): boolean {
    const parsed = BridgeLineSchema.safeParse(message);
    if (!parsed.success) return false;
    const line = parsed.data;
    if (line.type === "session") {
      const { type: _type, ...session } = line;
      this.session = session;
      for (const listener of this.sessionListeners) {
        try {
          listener(session);
        } catch {
          // One listener's failure must not keep the others from the news.
        }
      }
      return true;
    }
    const pending = this.pending.get(line.id);
    if (!pending) return true;
    this.pending.delete(line.id);
    clearTimeout(pending.timer);
    if (line.ok) pending.resolve(line.data);
    else pending.reject(new BridgeError(line.error));
    return true;
  }

  private failPending(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new BridgeError("The bridge disconnected."));
    }
    this.pending.clear();
  }
}

export class BridgeHub {
  readonly socketPath: string;
  private readonly dir: string;
  private readonly server: Server;
  private readonly options: BridgeHubOptions;
  private readonly links = new Map<string, BridgeLink>();
  private readonly sockets = new Set<Socket>();
  private unauthenticated = 0;
  private closed = false;

  /** Listens on a socket in a new private directory (mode 0700, like mkdtemp makes it). */
  static async open(options: BridgeHubOptions): Promise<BridgeHub> {
    const dir = await mkdtemp(join(options.parentDir ?? tmpdir(), "p2w-"));
    const socketPath = join(dir, SOCKET_NAME);
    if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH) {
      await rm(dir, { recursive: true, force: true });
      throw new BridgeError("The temp directory's path is too long for a Unix socket; set TMPDIR to a shorter one.");
    }
    const hub = new BridgeHub(dir, socketPath, options);
    try {
      await new Promise<void>((resolve, reject) => {
        hub.server.once("error", reject);
        hub.server.listen(socketPath, () => {
          hub.server.off("error", reject);
          resolve();
        });
      });
      await chmod(socketPath, 0o600);
    } catch (error) {
      await hub.close();
      throw error;
    }
    hub.server.on("error", () => options.log.warn("the bridge socket failed"));
    return hub;
  }

  private constructor(dir: string, socketPath: string, options: BridgeHubOptions) {
    this.dir = dir;
    this.socketPath = socketPath;
    this.options = options;
    this.server = createServer((socket) => this.accept(socket));
  }

  /** A new link with its own token, for one pi process about to start. */
  register(): BridgeLink {
    if (this.closed) throw new BridgeError("The bridge is closed.");
    const id = randomBytes(9).toString("base64url");
    const link = new BridgeLink(this.socketPath, id, randomBytes(32).toString("base64url"), () => this.links.delete(id));
    this.links.set(id, link);
    return link;
  }

  /** Links waiting for or holding a connection (for the debug status). */
  get size(): number {
    return this.links.size;
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const link of [...this.links.values()]) link.dispose();
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await rm(this.dir, { recursive: true, force: true });
  }

  private accept(socket: Socket): void {
    socket.on("error", () => socket.destroy());
    if (this.closed || this.unauthenticated >= MAX_UNAUTHENTICATED) {
      socket.destroy();
      return;
    }
    this.unauthenticated++;
    this.sockets.add(socket);
    let link: BridgeLink | undefined;
    let counted = true;
    const uncount = (): void => {
      if (counted) this.unauthenticated--;
      counted = false;
    };
    const timer = setTimeout(() => socket.destroy(), this.options.helloTimeoutMs ?? 5_000);
    socket.once("close", () => {
      clearTimeout(timer);
      this.sockets.delete(socket);
      uncount();
    });
    const decoder = new JsonlDecoder({
      maxLineBytes: MAX_BRIDGE_LINE_BYTES,
      onOverflow: () => {
        if (!link) socket.destroy();
        else this.options.log.warn("a bridge line was too long and was dropped");
      },
      onLine: (line) => {
        if (!link) {
          link = this.hello(line, socket);
          if (!link) return void socket.destroy();
          clearTimeout(timer);
          uncount();
          send(socket, { type: "welcome", protocol: BRIDGE_PROTOCOL });
          return;
        }
        if (!link.receive(parseJson(line))) this.options.log.warn("a bridge sent a malformed line");
      },
    });
    socket.on("data", (chunk: Buffer) => {
      decoder.push(chunk);
      if (!link && decoder.pendingBytes > MAX_HELLO_BYTES) socket.destroy();
    });
  }

  private hello(line: string, socket: Socket): BridgeLink | undefined {
    if (Buffer.byteLength(line) > MAX_HELLO_BYTES) return undefined;
    const hello = HelloSchema.safeParse(parseJson(line));
    const [id = "", secret = ""] = hello.success ? hello.data.token.split(".", 2) : [];
    const link = this.links.get(id);
    if (link?.claim(secret, socket)) return link;
    this.options.log.warn("refused a bridge connection: unknown or spent token");
    return undefined;
  }
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function send(socket: Socket, message: ServerToBridge): void {
  if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
}
