// Pi2Web's bridge (T7.1): a pi extension Pi2Web loads with `--extension`
// into every pi it starts, for what pi's RPC does not offer (the system
// prompt, Pi Web's session liveness registry; tree navigation, subagents
// and tool approval later). It uses
// only pi's public extension API and talks to the server over the channel in
// protocol.ts. Started by anything but Pi2Web, it does nothing.
import { connect } from "node:net";
import { sessionLivenessRegistry } from "./liveness.ts";
import { BridgeError, Channel, PROTOCOL_VERSION, SOCKET_ENV, TOKEN_ENV } from "./protocol.ts";

/** The part of pi's ExtensionContext the bridge uses. */
interface BridgeContext {
  getSystemPrompt(): string;
  sessionManager: { getSessionId(): string; getSessionFile(): string | undefined };
}

/** The part of pi's ExtensionAPI the bridge uses. */
interface BridgeApi {
  on(event: "session_start", handler: (event: { reason?: string }, ctx: BridgeContext) => unknown): void;
  on(event: "session_shutdown", handler: (event: unknown, ctx: BridgeContext) => unknown): void;
}

interface Credentials {
  socket: string;
  token: string;
}

/**
 * Process-wide, because pi creates a new extension instance when it replaces
 * the session (fork, clone, new session) and the environment is read once.
 */
interface BridgeState {
  credentials?: Credentials | null;
  channel?: Channel;
}

const STATE = Symbol.for("pi2web.bridge");

function bridgeState(): BridgeState {
  const holder = globalThis as { [STATE]?: BridgeState };
  return (holder[STATE] ??= {});
}

/**
 * The socket and this process's secret, read once and then removed from the
 * environment: pi passes its environment to every tool and command it runs,
 * and none of them may speak for this process.
 */
function takeCredentials(state: BridgeState): Credentials | null {
  if (state.credentials === undefined) {
    const socket = process.env[SOCKET_ENV];
    const token = process.env[TOKEN_ENV];
    Reflect.deleteProperty(process.env, SOCKET_ENV);
    Reflect.deleteProperty(process.env, TOKEN_ENV);
    state.credentials = socket && token ? { socket, token } : null;
  }
  return state.credentials;
}

/** Connects and says hello; resolves once the server welcomed this process. */
async function open(credentials: Credentials): Promise<Channel> {
  const socket = connect(credentials.socket);
  const channel = new Channel(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  channel.send({ type: "hello", protocol: PROTOCOL_VERSION, token: credentials.token });
  const answer = await channel.firstFrame();
  if (answer.type !== "welcome" || answer.protocol !== PROTOCOL_VERSION) {
    channel.close();
    throw new BridgeError(answer.type === "refused" ? `refused: ${answer.reason}` : "unexpected answer");
  }
  channel.establish();
  return channel;
}

export default function bridge(pi: BridgeApi): void {
  const state = bridgeState();
  const credentials = takeCredentials(state);
  if (!credentials) return;
  sessionLivenessRegistry();
  // The context of the session this instance serves; gone at its shutdown.
  let current: BridgeContext | undefined;
  const session = (): BridgeContext => {
    if (!current) throw new BridgeError("no session");
    return current;
  };

  // Sockets start with the session, never in the factory (pi's rule for long-lived resources).
  pi.on("session_start", async (event, ctx) => {
    current = ctx;
    state.channel?.close();
    let channel: Channel;
    try {
      channel = await open(credentials);
    } catch (error) {
      process.stderr.write(`pi2web bridge: not connected (${error instanceof Error ? error.message : "unknown error"})\n`);
      return;
    }
    // The session may have ended while the bridge was connecting.
    if (current !== ctx) return channel.close();
    state.channel = channel;
    channel.handle("ping", () => ({ pong: true }));
    channel.handle("system_prompt", () => ({ systemPrompt: session().getSystemPrompt() }));
    // Whether an extension keeps the session alive past the idle stop.
    channel.handle("liveness", () => {
      const { sessionManager } = session();
      const sessionFile = sessionManager.getSessionFile();
      return { active: sessionLivenessRegistry().hasActiveProvider({ sessionId: sessionManager.getSessionId(), ...(sessionFile ? { sessionFile } : {}) }) };
    });
    channel.send({
      type: "event",
      name: "session_start",
      data: { reason: event.reason ?? null, sessionId: ctx.sessionManager.getSessionId(), sessionFile: ctx.sessionManager.getSessionFile() ?? null },
    });
  });

  pi.on("session_shutdown", () => {
    current = undefined;
    state.channel?.close();
    state.channel = undefined;
  });
}
