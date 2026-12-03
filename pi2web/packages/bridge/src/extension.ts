// The bridge: a pi extension that Pi2Web loads into every pi process it starts
// (`--extension`). It connects to the server's socket and answers what RPC
// cannot: the system prompt, the providers and their usage, moves in the
// session tree (tree.ts). Only pi's public
// extension API; no dependencies, so pi can load it from anywhere.
import { connect } from "node:net";
import { Peer, RecordSocket } from "./channel.ts";
import { authProviders, providerUsage, type BridgeModelRegistry } from "./providers.ts";
import { TREE_COMMAND, TreeJobs, type TreeCommandContext } from "./tree.ts";
import { ENV_SOCKET, ENV_TOKEN, HELLO_TIMEOUT_MS, MAX_HELLO_BYTES, MAX_RECORD_BYTES, PROTOCOL_VERSION, type BridgeMethods, type Hello, type TreeNavigation } from "./protocol.ts";

/** The part of pi's ExtensionContext the bridge uses. */
export interface BridgeContext {
  getSystemPrompt(): string;
  sessionManager: { getSessionId(): string };
  modelRegistry: BridgeModelRegistry;
}

/** The part of pi's ExtensionAPI the bridge uses. */
export interface BridgeApi {
  on(event: "session_start" | "session_shutdown", handler: (event: unknown, ctx: BridgeContext) => unknown): void;
  registerCommand(name: string, options: { description?: string; handler: (args: string, ctx: TreeCommandContext) => Promise<void> }): void;
}

interface Credentials {
  socket: string;
  token: string;
}

// pi loads extensions afresh on /reload, fork and clone, in the same process.
// The secret leaves the environment at the first load, so commands the agent
// runs never inherit it; later loads find it here.
const SLOT = Symbol.for("pi2web.bridge.credentials");

export function takeCredentials(env: NodeJS.ProcessEnv = process.env): Credentials | undefined {
  const socket = env[ENV_SOCKET];
  const token = env[ENV_TOKEN];
  Reflect.deleteProperty(env, ENV_SOCKET);
  Reflect.deleteProperty(env, ENV_TOKEN);
  if (socket && token) Reflect.set(globalThis, SLOT, { socket, token } satisfies Credentials);
  return Reflect.get(globalThis, SLOT) as Credentials | undefined;
}

/** Connects and says hello; resolves once the server welcomed this process. */
export function connectBridge(credentials: Credentials, timeoutMs = HELLO_TIMEOUT_MS): Promise<Peer> {
  return new Promise((resolve, reject) => {
    const socket = connect(credentials.socket);
    const records = new RecordSocket(socket, MAX_HELLO_BYTES);
    const fail = (message: string) => {
      clearTimeout(timer);
      records.close();
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail("no welcome from Pi2Web"), timeoutMs);
    timer.unref();
    void records.closed.then(() => fail("Pi2Web closed the bridge connection"));
    socket.once("connect", () => {
      records.send({ type: "hello", protocol: PROTOCOL_VERSION, token: credentials.token, pid: process.pid } satisfies Hello);
    });
    const off = records.onRecord((record) => {
      off();
      const welcome = record as { type?: unknown; protocol?: unknown };
      if (welcome.type !== "welcome" || welcome.protocol !== PROTOCOL_VERSION) return fail("Pi2Web speaks another bridge protocol");
      clearTimeout(timer);
      records.maxRecordBytes = MAX_RECORD_BYTES;
      resolve(new Peer(records, "b"));
    });
  });
}

type Result<M extends keyof BridgeMethods> = BridgeMethods[M]["result"];

export default function bridge(pi: BridgeApi): void {
  const credentials = takeCredentials();
  if (!credentials) return;
  let ctx: BridgeContext | undefined;
  let peer: Peer | undefined;
  const trees = new TreeJobs();
  pi.registerCommand(TREE_COMMAND, { description: "Pi2Web: moves the session's leaf (internal)", handler: (args, commandCtx) => trees.run(args, commandCtx) });

  const current = (): BridgeContext => {
    if (!ctx) throw new Error("The session is not ready.");
    return ctx;
  };

  pi.on("session_start", async (_event, startCtx) => {
    ctx = startCtx;
    // pi reads its RPC input only after session_start: awaiting here means the
    // bridge is connected (or has failed) before the server's first answer.
    try {
      peer = await connectBridge(credentials, 2_000);
    } catch (error) {
      console.error(`pi2web bridge: ${error instanceof Error ? error.message : "could not connect"}`);
      return;
    }
    peer.handle("ping", (): Result<"ping"> => ({ pid: process.pid, sessionId: ctx?.sessionManager.getSessionId() }));
    peer.handle("system_prompt", (): Result<"system_prompt"> => ({ systemPrompt: current().getSystemPrompt() }));
    peer.handle("auth_providers", (): Result<"auth_providers"> => ({ providers: authProviders(current().modelRegistry) }));
    peer.handle("provider_usage", (params): Promise<Result<"provider_usage">> => {
      const providerId = (params as { providerId?: unknown } | undefined)?.providerId;
      if (typeof providerId !== "string") throw new Error("providerId is required.");
      return providerUsage(current().modelRegistry, providerId);
    });
    peer.handle("tree_arm", (params): Result<"tree_arm"> => {
      const navigation = treeNavigation(params);
      return { command: `/${TREE_COMMAND} ${trees.arm(navigation)}` };
    });
    peer.handle("tree_outcome", (params): Result<"tree_outcome"> => {
      const nonce = (params as { nonce?: unknown } | undefined)?.nonce;
      if (typeof nonce !== "string") throw new Error("nonce is required.");
      return trees.outcome(nonce);
    });
  });

  // The context goes stale when pi tears this runtime down; the next load connects anew.
  pi.on("session_shutdown", () => {
    ctx = undefined;
    peer?.close();
    peer = undefined;
  });
}

/** The server's navigation, taken field by field: nothing else reaches pi. */
function treeNavigation(params: unknown): TreeNavigation {
  const p = (typeof params === "object" && params !== null ? params : {}) as Record<string, unknown>;
  if (typeof p.targetId !== "string" || !p.targetId) throw new Error("targetId is required.");
  return {
    targetId: p.targetId,
    ...(typeof p.summarize === "boolean" ? { summarize: p.summarize } : {}),
    ...(typeof p.customInstructions === "string" ? { customInstructions: p.customInstructions } : {}),
    ...(typeof p.replaceInstructions === "boolean" ? { replaceInstructions: p.replaceInstructions } : {}),
    ...(typeof p.label === "string" ? { label: p.label } : {}),
  };
}
