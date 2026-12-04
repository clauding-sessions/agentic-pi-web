// The server end of the bridge channel. One Unix socket in a private folder
// serves every pi the server starts; each pi gets its own channel: an id and a
// random secret, handed over in pi's environment. A connection that does not
// prove a live channel's secret in its first line is closed without a reason.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { BridgeCallError, Peer, type Handler } from "./peer.ts";
import { ENV_CHANNEL, ENV_SOCKET, ENV_TOKEN, LineReader, MAX_FRAME_BYTES, MAX_HELLO_BYTES, PROTOCOL_VERSION, encodeFrame } from "./protocol.ts";

/** The extension file pi loads with `--extension`. */
export const BRIDGE_EXTENSION = fileURLToPath(new URL("./extension.ts", import.meta.url));

const HELLO_TIMEOUT_MS = 5_000;
/** Connections that have not said hello yet; more are closed at once. */
const MAX_HANDSHAKES = 16;
/** sun_path holds 104 bytes on macOS (108 on Linux), the terminating NUL included. */
const MAX_SOCKET_PATH_BYTES = 103;
const DEFAULT_CALL_TIMEOUT_MS = 10_000;

const method = z.string().min(1).max(100);
const id = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const helloSchema = z.strictObject({
  type: z.literal("hello"),
  version: z.number(),
  channel: z.string().max(100),
  token: z.string().max(200),
});
const frameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("call"), id, method, params: z.unknown().optional() }),
  z.strictObject({ type: z.literal("result"), id, result: z.unknown().optional() }),
  z.strictObject({ type: z.literal("error"), id, message: z.string().max(10_000) }),
  z.strictObject({ type: z.literal("notify"), method, params: z.unknown().optional() }),
]);

/** Answers a call the bridge makes to the server, for the channel it came on. */
export type HostHandler = (channel: BridgeChannel, params: unknown) => unknown;
export type ChannelState = "waiting" | "connected" | "closed";

const digest = (token: string): Buffer => createHash("sha256").update(token).digest();

export class BridgeChannel {
  readonly id = randomUUID();
  /** For the pi of this channel: its extension argument and environment. */
  readonly args: readonly string[] = ["--extension", BRIDGE_EXTENSION];
  readonly env: Readonly<Record<string, string>>;
  private readonly tokenDigest: Buffer;
  private readonly host: BridgeHost;
  private socket: Socket | undefined;
  private peer: Peer | undefined;
  private closed = false;
  private readonly waiters = new Set<() => void>();
  private readonly notifyListeners = new Set<(method: string, params: unknown) => void>();

  constructor(host: BridgeHost, socketPath: string) {
    this.host = host;
    const token = randomBytes(32).toString("base64url");
    this.tokenDigest = digest(token);
    this.env = { [ENV_SOCKET]: socketPath, [ENV_CHANNEL]: this.id, [ENV_TOKEN]: token };
  }

  get state(): ChannelState {
    return this.closed ? "closed" : this.peer ? "connected" : "waiting";
  }

  /** Calls the bridge; waits for it to connect within the same timeout. */
  async call(name: string, params?: unknown, options: { timeoutMs?: number } = {}): Promise<unknown> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    const started = Date.now();
    if (!this.peer) await this.connected(timeoutMs);
    if (!this.peer) throw new BridgeCallError("The bridge is not connected.");
    return this.peer.call(name, params, Math.max(1, timeoutMs - (Date.now() - started)));
  }

  /** Notifications from the bridge (e.g. `session_start`). */
  onNotify(listener: (method: string, params: unknown) => void): () => void {
    this.notifyListeners.add(listener);
    return () => this.notifyListeners.delete(listener);
  }

  /** The channel's pi is gone: its secret stops working. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.detach();
    this.host.forget(this);
    for (const wake of this.waiters) wake();
  }

  /** @internal Constant-time check of a presented secret. */
  matches(token: string): boolean {
    return !this.closed && timingSafeEqual(digest(token), this.tokenDigest);
  }

  /** @internal A connection proved the secret; a newer one replaces an older one (pi replaced its runtime). */
  attach(socket: Socket, reader: LineReader, handlers: ReadonlyMap<string, HostHandler>): void {
    this.detach();
    const bound = new Map<string, Handler>([...handlers].map(([name, handler]) => [name, (params: unknown) => handler(this, params)]));
    const peer = new Peer({
      send: (frame) => socket.write(encodeFrame(frame)),
      handlers: bound,
      onNotify: (name, params) => {
        for (const listener of this.notifyListeners) {
          try {
            listener(name, params);
          } catch {
            // A listener's failure is its own.
          }
        }
      },
    });
    this.socket = socket;
    this.peer = peer;
    reader.maxBytes = MAX_FRAME_BYTES;
    socket.removeAllListeners("data");
    socket.on("data", (chunk: Buffer) => {
      const lines = reader.push(chunk);
      if (!lines) return socket.destroy();
      for (const line of lines) {
        const frame = parseLine(line, frameSchema);
        if (!frame) return socket.destroy();
        peer.receive(frame);
      }
    });
    socket.on("close", () => {
      if (this.socket === socket) this.detach();
    });
    socket.write(encodeFrame({ type: "welcome", version: PROTOCOL_VERSION }));
    for (const wake of this.waiters) wake();
  }

  private detach(): void {
    this.peer?.close();
    this.socket?.destroy();
    this.peer = undefined;
    this.socket = undefined;
  }

  private connected(timeoutMs: number): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.waiters.add(done);
    });
  }
}

function parseLine<T>(line: string, schema: z.ZodType<T>): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export class BridgeHost {
  readonly socketPath: string;
  private readonly dir: string;
  private readonly server: Server;
  private readonly channels = new Map<string, BridgeChannel>();
  private readonly handlers = new Map<string, HostHandler>();
  private handshakes = 0;
  private refused = 0;

  private constructor(dir: string, server: Server) {
    this.dir = dir;
    this.socketPath = join(dir, "s");
    this.server = server;
  }

  /** Listens on a new socket in a fresh private folder (`mkdtemp`, 0700) under `parent`. */
  static async listen(parent: string = tmpdir()): Promise<BridgeHost> {
    const dir = mkdtempSync(join(parent, "p2w-bridge-"));
    if (Buffer.byteLength(join(dir, "s")) > MAX_SOCKET_PATH_BYTES) {
      rmSync(dir, { recursive: true, force: true });
      throw new Error(`The bridge socket path under ${parent} is too long; set TMPDIR to a shorter folder.`);
    }
    const server = createServer();
    const host = new BridgeHost(dir, server);
    server.on("connection", (socket) => host.accept(socket));
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(host.socketPath, () => {
          server.off("error", reject);
          resolve();
        });
      });
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
    server.unref();
    return host;
  }

  /** A channel for one pi process; close it when the process ends. */
  open(): BridgeChannel {
    const channel = new BridgeChannel(this, this.socketPath);
    this.channels.set(channel.id, channel);
    return channel;
  }

  /** Lets the bridge call the server: `method` answered by `handler`, for every channel. */
  handle(method: string, handler: HostHandler): void {
    this.handlers.set(method, handler);
  }

  status(): { channels: number; connected: number; refused: number } {
    const all = [...this.channels.values()];
    return { channels: all.length, connected: all.filter((c) => c.state === "connected").length, refused: this.refused };
  }

  async close(): Promise<void> {
    for (const channel of [...this.channels.values()]) channel.close();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    rmSync(this.dir, { recursive: true, force: true });
  }

  /** @internal */
  forget(channel: BridgeChannel): void {
    if (this.channels.get(channel.id) === channel) this.channels.delete(channel.id);
  }

  private accept(socket: Socket): void {
    if (this.handshakes >= MAX_HANDSHAKES) {
      this.refused++;
      socket.destroy();
      return;
    }
    this.handshakes++;
    let pending = true;
    const finish = (channel?: BridgeChannel, reader?: LineReader) => {
      if (!pending) return;
      pending = false;
      this.handshakes--;
      clearTimeout(timer);
      if (channel && reader) channel.attach(socket, reader, this.handlers);
      else {
        this.refused++;
        socket.destroy();
      }
    };
    const timer = setTimeout(() => finish(), HELLO_TIMEOUT_MS);
    timer.unref();
    const reader = new LineReader(MAX_HELLO_BYTES);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => finish());
    socket.on("data", (chunk: Buffer) => {
      if (!pending) return;
      const lines = reader.push(chunk);
      if (!lines) return finish();
      if (lines.length === 0) return;
      // The hello must stand alone: the bridge sends nothing else before the welcome.
      const hello = lines.length === 1 ? parseLine(lines[0] ?? "", helloSchema) : undefined;
      const channel = hello && hello.version === PROTOCOL_VERSION ? this.channels.get(hello.channel) : undefined;
      finish(channel && hello && channel.matches(hello.token) ? channel : undefined, reader);
    });
  }
}
