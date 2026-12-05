// Opening one channel to the orchestrator: TLS with the device certificate to
// the pinned listener key, then the handshake. The runner sends nothing until
// the orchestrator's hello has come (it has checked the device by then).
import {
  CHANNELS,
  LIMITS,
  PROTOCOL_VERSION,
  TIMING,
  readOrchestratorHello,
  readWelcome,
  type ChannelOpen,
  type Welcome,
} from "@pi2web/remote-protocol";
import { FramedSocket, type RunnerIdentity } from "@pi2web/remote-tls";

export class ChannelRefused extends Error {
  override name = "ChannelRefused";
  /** `version`: no reconnect helps until one side is updated. */
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface OpenedChannel {
  framed: FramedSocket;
  welcome: Welcome;
  /** The listener key of this connection (for `listener.pins`). */
  pin: string;
}

export interface ChannelSoftware {
  software: string;
  pi: string | null;
}

export async function openChannel(identity: RunnerIdentity, channel: ChannelOpen, software: ChannelSoftware, timeoutMs = TIMING.handshakeTimeoutMs): Promise<OpenedChannel> {
  const { socket, pin } = await identity.connect(timeoutMs);
  const framed = new FramedSocket(socket, LIMITS.handshakeFrameBytes);
  try {
    const hello = await framed.next(timeoutMs);
    if (hello === null) throw new ChannelRefused("closed", "The orchestrator closed the connection: this device may be revoked.");
    const read = readOrchestratorHello(hello);
    if (read.kind === "refused") throw new ChannelRefused(read.refuse.reason, read.refuse.message);
    if (read.kind === "refuse") {
      framed.finish(read.refuse);
      throw new ChannelRefused(read.refuse.reason, read.refuse.message);
    }
    framed.send({ type: "hello", role: "runner", protocol: PROTOCOL_VERSION, software: software.software, pi: software.pi, channel });
    const answer = await framed.next(timeoutMs);
    if (answer === null) throw new ChannelRefused("closed", "The orchestrator closed the connection during the handshake.");
    const welcome = readWelcome(answer, channel.kind);
    if (!welcome.ok) throw new ChannelRefused("protocol_error", welcome.message);
    if (welcome.message.type === "refuse") throw new ChannelRefused(welcome.message.reason, welcome.message.message);
    framed.maxFrameBytes = CHANNELS[channel.kind].maxFrameBytes;
    return { framed, welcome: welcome.message, pin };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

/** Callers waiting for the next control connection; `wait` rejects when its signal aborts. */
export class Waiters {
  private readonly listeners = new Set<() => void>();

  wait(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new Error("aborted"));
    return new Promise((resolve, reject) => {
      const done = () => {
        this.listeners.delete(done);
        signal.removeEventListener("abort", stop);
        resolve();
      };
      const stop = () => {
        this.listeners.delete(done);
        reject(new Error("aborted"));
      };
      this.listeners.add(done);
      signal.addEventListener("abort", stop, { once: true });
    });
  }

  release(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
