// Authenticated connections of paired devices, after the device list let them
// through (remote-listener.ts). The orchestrator speaks first (its hello),
// checks the runner's hello and opens the control channel. Sessions and
// transfers come with the runner (T12.3); until then they are refused.
import type { TLSSocket } from "node:tls";
import {
  CHANNELS,
  LIMITS,
  PROTOCOL_VERSION,
  TIMING,
  parseMessage,
  readRunnerHello,
  type Refuse,
} from "@pi2web/remote-protocol";
import { FramedSocket, type DeviceRecord } from "@pi2web/remote-tls";

export interface ControlChannel {
  socket: TLSSocket;
  framed: FramedSocket;
  minor: number;
  since: string;
}

export class RemoteConnections {
  private readonly software: string;
  private readonly control = new Map<string, ControlChannel>();

  constructor(software: string) {
    this.software = software;
  }

  online(deviceId: string): ControlChannel | undefined {
    return this.control.get(deviceId);
  }

  async accept(device: DeviceRecord, socket: TLSSocket): Promise<void> {
    const framed = new FramedSocket(socket, LIMITS.handshakeFrameBytes);
    framed.send({ type: "hello", role: "orchestrator", protocol: PROTOCOL_VERSION, software: this.software });
    const text = await framed.next(TIMING.handshakeTimeoutMs);
    if (text === null) return;
    const read = readRunnerHello(text);
    if (read.kind === "refused") return void socket.end();
    if (read.kind === "refuse") return framed.finish(read.refuse);
    const channel = read.hello.channel;
    if (channel.kind !== "control") {
      const refuse: Refuse = channel.kind === "session"
        ? { type: "refuse", reason: "unknown_session", message: "No such session on this orchestrator." }
        : { type: "refuse", reason: "unknown_transfer", message: "No such transfer on this orchestrator." };
      return framed.finish(refuse);
    }
    // The device's newest control connection wins: the old one is usually a connection the network dropped silently.
    const previous = this.control.get(device.id);
    if (previous) previous.framed.finish({ type: "bye", reason: "replaced" });
    const entry: ControlChannel = { socket, framed, minor: read.minor, since: new Date().toISOString() };
    this.control.set(device.id, entry);
    socket.once("close", () => {
      if (this.control.get(device.id) === entry) this.control.delete(device.id);
    });
    framed.send({ type: "welcome", kind: "control", minor: read.minor });
    framed.maxFrameBytes = LIMITS.controlFrameBytes;
    await this.serveControl(entry);
  }

  private async serveControl(entry: ControlChannel): Promise<void> {
    for (;;) {
      const text = await entry.framed.next(TIMING.peerTimeoutMs);
      if (text === null) return;
      const parsed = parseMessage(CHANNELS.control.toOrchestrator, text);
      if (!parsed.ok) return entry.framed.finish({ type: "bye", reason: "protocol_error", message: parsed.message });
      const message = parsed.message;
      if (message.type === "ping") entry.framed.send({ type: "pong", nonce: message.nonce });
      else if (message.type === "bye") return void entry.socket.end();
      // Status and responses are read by the runner's integration (T12.3, T12.4).
    }
  }

  close(): void {
    for (const entry of this.control.values()) entry.socket.destroy();
    this.control.clear();
  }
}
