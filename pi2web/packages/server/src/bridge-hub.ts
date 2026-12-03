// The server's end of the bridge channel (PLAN §8 E29). One Unix socket in a
// private folder; every pi process gets its own secret, so a connection names
// the process it comes from. What a bridge sends is input from the pi process
// (its extensions, the agent's code): checked and limited, never trusted.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  ChannelError,
  ENV_SOCKET,
  ENV_TOKEN,
  HELLO_TIMEOUT_MS,
  MAX_HELLO_BYTES,
  MAX_RECORD_BYTES,
  PROTOCOL_VERSION,
  Peer,
  RecordSocket,
  TREE_COMMAND,
  type BridgeMethods,
  type Event,
  type Welcome,
} from "@pi2web/bridge";

export interface BridgeLogger {
  warn(message: string): void;
}

/** Connections that have not said hello yet; more are dropped at once. */
const MAX_UNAUTHENTICATED = 32;
const DEFAULT_TIMEOUT_MS = 10_000;
// Unix socket paths are limited to 104 bytes on macOS and 108 on Linux.
const MAX_SOCKET_PATH = 100;

const helloSchema = z.object({
  type: z.literal("hello"),
  protocol: z.number().int(),
  token: z.string().min(1).max(200),
  pid: z.number().int().positive(),
});

const shortText = z.string().max(200);
const authProvider = z.object({
  id: shortText,
  name: shortText,
  apiKeyLogin: z.boolean(),
  oauthName: shortText.optional(),
  status: z.object({ configured: z.boolean(), source: shortText.optional() }),
  credentialType: z.enum(["api_key", "oauth"]).optional(),
  modelCount: z.number().int().nonnegative(),
  extension: z.boolean(),
});

/** `/p2w-navigate-tree <nonce>`: the prompt that runs an armed tree navigation. */
export const TREE_COMMAND_LINE = new RegExp(`^/${TREE_COMMAND} ([0-9a-f]{32})$`);

const RESULTS = {
  ping: z.object({ pid: z.number().int(), sessionId: shortText.optional() }),
  system_prompt: z.object({ systemPrompt: z.string() }),
  auth_providers: z.object({ providers: z.array(authProvider).max(1000) }),
  provider_usage: z.union([
    z.object({ status: z.literal("ready"), payload: z.record(z.string(), z.unknown()) }),
    z.object({ status: z.enum(["auth-unavailable", "query-failed"]) }),
  ]),
  // Sent to pi as a prompt: only the bridge's own command with a nonce.
  tree_arm: z.object({ command: z.string().regex(TREE_COMMAND_LINE) }),
  tree_outcome: z.union([z.object({ cancelled: z.boolean() }), z.object({ error: z.string().max(300) })]),
} satisfies { [M in keyof BridgeMethods]: z.ZodType<BridgeMethods[M]["result"]> };

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** One pi process's side of the channel: its secret, and its bridge while connected. */
export class BridgeLink {
  readonly env: Readonly<Record<string, string>>;
  private peer: Peer | undefined;
  private readonly eventListeners = new Set<(event: Event) => void>();
  private readonly connectListeners = new Set<() => void>();

  constructor(socketPath: string, token: string) {
    this.env = { [ENV_SOCKET]: socketPath, [ENV_TOKEN]: token };
  }

  get connected(): boolean {
    return this.peer?.open ?? false;
  }

  /** Asks the bridge; the answer is checked against the method's schema. */
  async request<M extends keyof BridgeMethods>(method: M, params: BridgeMethods[M]["params"], timeoutMs = DEFAULT_TIMEOUT_MS): Promise<BridgeMethods[M]["result"]> {
    const peer = this.peer;
    if (!peer?.open) throw new ChannelError("The bridge is not connected.");
    const parsed = RESULTS[method].safeParse(await peer.request(method, params, timeoutMs));
    if (!parsed.success) throw new ChannelError(`The bridge sent an invalid answer to ${method}.`);
    return parsed.data as BridgeMethods[M]["result"];
  }

  /** Events from the bridge, across reconnects (pi reloads extensions on /reload, fork, clone). */
  onEvent(listener: (event: Event) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onConnect(listener: () => void): () => void {
    this.connectListeners.add(listener);
    return () => this.connectListeners.delete(listener);
  }

  /** A new load of the bridge in the same process replaces the old connection. */
  attach(peer: Peer): void {
    this.peer?.close();
    this.peer = peer;
    peer.onEvent((event) => {
      for (const listener of this.eventListeners) listener(event);
    });
    for (const listener of this.connectListeners) listener();
  }

  close(): void {
    this.peer?.close();
    this.peer = undefined;
    this.eventListeners.clear();
    this.connectListeners.clear();
  }
}

export type BridgeHandler = (link: BridgeLink, params: unknown) => unknown;

export class BridgeHub {
  readonly socketPath: string;
  private readonly dir: string;
  private readonly server: Server;
  private readonly log: BridgeLogger;
  private readonly links = new Map<string, BridgeLink>();
  private readonly handlers = new Map<string, BridgeHandler>();
  private readonly helloTimeoutMs: number;
  private unauthenticated = 0;

  private constructor(dir: string, server: Server, log: BridgeLogger, helloTimeoutMs: number) {
    this.dir = dir;
    this.helloTimeoutMs = helloTimeoutMs;
    this.socketPath = join(dir, "bridge.sock");
    this.server = server;
    this.log = log;
  }

  /** Listens on a socket in a fresh folder only this user can enter (mkdtemp: 0700). */
  static async start(log: BridgeLogger, options: { parent?: string; helloTimeoutMs?: number } = {}): Promise<BridgeHub> {
    const parent = options.parent ?? tmpdir();
    const base = join(parent, "p2w-XXXXXX", "bridge.sock").length <= MAX_SOCKET_PATH ? parent : "/tmp";
    const dir = mkdtempSync(join(base, "p2w-"));
    const server = createServer();
    const hub = new BridgeHub(dir, server, log, options.helloTimeoutMs ?? HELLO_TIMEOUT_MS);
    server.on("connection", (socket) => hub.accept(socket));
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(hub.socketPath, () => resolve());
      });
      chmodSync(hub.socketPath, 0o600);
    } catch (error) {
      server.close();
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
    return hub;
  }

  /** A secret for one pi process; its environment carries `link.env`. */
  issue(): BridgeLink {
    const token = randomBytes(32).toString("base64url");
    const link = new BridgeLink(this.socketPath, token);
    this.links.set(hashToken(token), link);
    return link;
  }

  /** The process ended: its secret stops working. */
  revoke(link: BridgeLink): void {
    for (const [hash, candidate] of this.links) if (candidate === link) this.links.delete(hash);
    link.close();
  }

  /** Answers a request any bridge may send; `link` says which process asked. */
  handle(method: string, handler: BridgeHandler): void {
    this.handlers.set(method, handler);
  }

  async close(): Promise<void> {
    for (const link of this.links.values()) link.close();
    this.links.clear();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    rmSync(this.dir, { recursive: true, force: true });
  }

  private accept(socket: Socket): void {
    if (this.unauthenticated >= MAX_UNAUTHENTICATED) {
      socket.destroy();
      return;
    }
    this.unauthenticated++;
    const records = new RecordSocket(socket, MAX_HELLO_BYTES);
    let pending = true;
    let off: () => void = () => {};
    const settle = () => {
      if (!pending) return;
      pending = false;
      this.unauthenticated--;
      clearTimeout(timer);
      off();
    };
    const timer = setTimeout(() => {
      settle();
      records.close();
    }, this.helloTimeoutMs);
    timer.unref();
    void records.closed.then(settle);
    off = records.onRecord((record) => {
      settle();
      const link = this.authenticate(record);
      if (!link) {
        records.close();
        return;
      }
      records.maxRecordBytes = MAX_RECORD_BYTES;
      const peer = new Peer(records, "s");
      for (const [method, handler] of this.handlers) peer.handle(method, (params) => handler(link, params));
      records.send({ type: "welcome", protocol: PROTOCOL_VERSION } satisfies Welcome);
      link.attach(peer);
    });
  }

  private authenticate(record: unknown): BridgeLink | undefined {
    const hello = helloSchema.safeParse(record);
    if (!hello.success) return undefined;
    const link = this.links.get(hashToken(hello.data.token));
    if (!link) return undefined;
    if (hello.data.protocol !== PROTOCOL_VERSION) {
      this.log.warn(`the bridge in pi process ${hello.data.pid} speaks protocol ${hello.data.protocol}, expected ${PROTOCOL_VERSION}`);
      return undefined;
    }
    return link;
  }
}
