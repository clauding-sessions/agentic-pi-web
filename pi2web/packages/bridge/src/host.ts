// The server's end of the bridge. One Unix socket in a private folder (0700)
// serves every pi the server starts. Each start gets its own launch: a random
// id and secret in a key file (0600) that the extension reads and deletes at
// once, so neither appears in pi's environment (/proc/<pid>/environ) or
// reaches the commands its tools run. A key works once and expires with the
// start; a connection without a valid hello is dropped.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeRecord } from "@pi2web/pi-rpc/jsonl";
import { BridgeLink } from "./link.ts";
import { BRIDGE_PROTOCOL, ENV_KEY_FILE, ENV_SOCKET, HelloSchema, MAX_HELLO_BYTES } from "./protocol.ts";

/** The extension pi loads with `--extension`. */
export const BRIDGE_EXTENSION = fileURLToPath(new URL("./extension.ts", import.meta.url));

export interface BridgeHostOptions {
  log: { warn(message: string): void };
  /** Where the private folder goes; the socket path must stay short (104 bytes on macOS). */
  parentDir?: string;
  helloTimeoutMs?: number;
  /** How long a key stays valid: pi must connect within this. */
  launchTimeoutMs?: number;
}

/** What one pi start needs: its arguments and environment, and the connection once it comes. */
export interface BridgeLaunch {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** Resolves when this pi's bridge has connected; rejects when it is cancelled or expires. */
  readonly connected: Promise<BridgeLink>;
  /** pi ended or the start failed: the key stops working. */
  cancel(): void;
}

interface PendingLaunch {
  token: Buffer;
  keyFile: string;
  timer: NodeJS.Timeout;
  resolve: (link: BridgeLink) => void;
  reject: (error: Error) => void;
}

const MAX_UNAUTHENTICATED = 32;

export class BridgeHost {
  readonly socketPath: string;
  private readonly dir: string;
  private readonly server: Server;
  private readonly options: BridgeHostOptions;
  private readonly launches = new Map<string, PendingLaunch>();
  private readonly links = new Set<BridgeLink>();
  private unauthenticated = 0;
  private closed = false;
  ready: Promise<void> = Promise.resolve();

  private constructor(options: BridgeHostOptions, dir: string, server: Server) {
    this.options = options;
    this.dir = dir;
    this.socketPath = join(dir, "bridge.sock");
    this.server = server;
  }

  /** Listens at once; `ready` settles when the socket is bound. */
  static open(options: BridgeHostOptions): BridgeHost {
    const parent = options.parentDir ?? (join(tmpdir(), "p2w-XXXXXX", "bridge.sock").length < 100 ? tmpdir() : "/tmp");
    const dir = mkdtempSync(join(parent, "p2w-"));
    chmodSync(dir, 0o700);
    const server = createServer();
    const host = new BridgeHost(options, dir, server);
    server.on("connection", (socket) => host.accept(socket));
    host.ready = new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(host.socketPath, () => resolve());
    }).then(
      () => chmodSync(host.socketPath, 0o600),
      (error: unknown) => {
        host.closed = true;
        rmSync(dir, { recursive: true, force: true });
        throw error;
      },
    );
    host.ready.catch(() => undefined);
    return host;
  }

  static async start(options: BridgeHostOptions): Promise<BridgeHost> {
    const host = BridgeHost.open(options);
    await host.ready;
    return host;
  }

  launch(): BridgeLaunch {
    if (this.closed) throw new Error("The bridge host is closed.");
    const id = randomBytes(16).toString("hex");
    const token = randomBytes(32);
    const keyFile = join(this.dir, `${id}.key`);
    writeFileSync(keyFile, JSON.stringify({ id, token: token.toString("hex") }), { flag: "wx", mode: 0o600 });
    let pending!: PendingLaunch;
    const connected = new Promise<BridgeLink>((resolve, reject) => {
      const timer = setTimeout(() => this.drop(id, new Error("pi's bridge did not connect in time.")), this.options.launchTimeoutMs ?? 60_000);
      timer.unref();
      pending = { token, keyFile, timer, resolve, reject };
    });
    // A start that never connects must not leave an unhandled rejection behind.
    connected.catch(() => undefined);
    this.launches.set(id, pending);
    return {
      args: ["--extension", BRIDGE_EXTENSION],
      env: { [ENV_SOCKET]: this.socketPath, [ENV_KEY_FILE]: keyFile },
      connected,
      cancel: () => this.drop(id, new Error("The pi start was cancelled.")),
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const id of [...this.launches.keys()]) this.drop(id, new Error("The server is shutting down."));
    for (const link of this.links) link.close();
    await new Promise<void>((resolve) => (this.server.listening ? this.server.close(() => resolve()) : resolve()));
    rmSync(this.dir, { recursive: true, force: true });
  }

  private drop(id: string, error: Error): void {
    const pending = this.launches.get(id);
    if (!pending) return;
    this.launches.delete(id);
    clearTimeout(pending.timer);
    removeQuietly(pending.keyFile);
    pending.reject(error);
  }

  /** Reads exactly one small hello line; anything else ends the connection. */
  private accept(socket: Socket): void {
    if (this.closed || this.unauthenticated >= MAX_UNAUTHENTICATED) {
      socket.destroy();
      return;
    }
    this.unauthenticated++;
    let buffered = Buffer.alloc(0);
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      this.unauthenticated--;
      clearTimeout(timer);
      socket.off("data", onData);
    };
    const reject = (reason: string): void => {
      finish();
      socket.destroy();
      this.options.log.warn(`bridge connection refused: ${reason}`);
    };
    const timer = setTimeout(() => reject("no hello"), this.options.helloTimeoutMs ?? 10_000);
    timer.unref();
    const onData = (chunk: Buffer): void => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf(0x0a);
      if (end === -1) {
        if (buffered.length > MAX_HELLO_BYTES) reject("hello too large");
        return;
      }
      if (end > MAX_HELLO_BYTES) return reject("hello too large");
      const launch = this.authenticate(buffered.subarray(0, end).toString("utf8"));
      if (!launch) return reject("invalid key");
      finish();
      this.welcome(socket, launch.pending, launch.pid, buffered.subarray(end + 1));
    };
    socket.on("data", onData);
    socket.on("error", () => reject("socket error"));
  }

  private authenticate(line: string): { pending: PendingLaunch; pid: number } | undefined {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return undefined;
    }
    const hello = HelloSchema.safeParse(parsed);
    if (!hello.success || hello.data.protocol !== BRIDGE_PROTOCOL) return undefined;
    const pending = this.launches.get(hello.data.id);
    if (!pending || !timingSafeEqual(pending.token, Buffer.from(hello.data.token, "hex"))) return undefined;
    // One connection per key.
    this.launches.delete(hello.data.id);
    clearTimeout(pending.timer);
    removeQuietly(pending.keyFile);
    return { pending, pid: hello.data.pid };
  }

  private welcome(socket: Socket, pending: PendingLaunch, pid: number, leftover: Buffer): void {
    socket.removeAllListeners("error");
    const link = new BridgeLink(socket, pid, leftover, this.options.log);
    this.links.add(link);
    void link.closed.then(() => this.links.delete(link));
    socket.write(encodeRecord({ type: "welcome", protocol: BRIDGE_PROTOCOL }));
    pending.resolve(link);
  }
}

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // The extension deleted it already, as it should.
  }
}
