// Authenticated connections of paired devices, after the device list let them
// through (remote-listener.ts). The orchestrator speaks first (its hello),
// checks the runner's hello and opens the channel it names: the device's
// control channel (requests, status, certificate renewal) or a session's
// channel (pi's records, numbered, resent after a reconnect). Everything a
// runner sends is checked by the channel's schema (Link); session ids are
// kept per device, so one device cannot reach another's sessions (R8).
import type { TLSSocket } from "node:tls";
import {
  CHANNELS,
  LIMITS,
  PROTOCOL_VERSION,
  TIMING,
  methodAvailable,
  readRunnerHello,
  type ControlToOrchestrator,
  type SessionToOrchestrator,
} from "@pi2web/remote-protocol";
import { FramedSocket, Link, renewalDue, type DeviceRecord, type LinkTiming } from "@pi2web/remote-tls";
import { DeviceControl } from "./device-control.ts";
import { RemoteSessionStream } from "./session-stream.ts";

export interface ConnectionsOptions {
  /** Signs a renewed device certificate for a key proven on `socket` (OrchestratorRemote.renewDevice). */
  renew?(deviceId: string, socket: TLSSocket, publicKey: string, proof: string): string;
  timing?: Partial<LinkTiming>;
  log?: { warn(message: string): void };
  /** A model channel (1.3): the model proxy welcomes or refuses it and follows the call; `track`/`untrack` keep its link closable. */
  onModelChannel?(device: DeviceRecord, framed: FramedSocket, minor: number, track: (link: Link<{ type: string }>) => void, untrack: (link: Link<{ type: string }>) => void): void;
  /** A transfer channel (1.4): the transfer offers send the file, or refuse an id they do not know. */
  onTransferChannel?(device: DeviceRecord, framed: FramedSocket, minor: number, transferId: string, track: (link: Link<{ type: string }>) => void, untrack: (link: Link<{ type: string }>) => void): void;
  /** A session channel opened for a run this orchestrator did not know (it restarted). */
  onUnknownRun?(deviceId: string, sessionId: string): void;
}

interface DeviceEntry {
  control: DeviceControl;
  sessions: Map<string, RemoteSessionStream>;
}

export class RemoteConnections {
  private readonly software: string;
  private readonly options: ConnectionsOptions;
  private readonly devices = new Map<string, DeviceEntry>();
  private readonly links = new Set<Link<{ type: string }>>();

  constructor(software: string, options: ConnectionsOptions = {}) {
    this.software = software;
    this.options = options;
  }

  private entry(deviceId: string): DeviceEntry {
    let entry = this.devices.get(deviceId);
    if (!entry) this.devices.set(deviceId, (entry = { control: new DeviceControl(), sessions: new Map() }));
    return entry;
  }

  online(deviceId: string): boolean {
    return this.devices.get(deviceId)?.control.online ?? false;
  }

  /** The device's control channel: requests and status, also while it is away. */
  control(deviceId: string): DeviceControl {
    return this.entry(deviceId).control;
  }

  /**
   * The current run of a device's session, by the runner's id; created on
   * first use. A run whose pi has exited leaves the list, so resuming the
   * session starts a new stream.
   */
  session(deviceId: string, sessionId: string, sent = 0): RemoteSessionStream {
    const { sessions } = this.entry(deviceId);
    let stream = sessions.get(sessionId);
    if (!stream) {
      const created: RemoteSessionStream = new RemoteSessionStream(deviceId, sessionId, {
        sent,
        onExit: () => {
          if (sessions.get(sessionId) === created) sessions.delete(sessionId);
        },
      });
      sessions.set(sessionId, (stream = created));
    }
    return stream;
  }

  /** The device was revoked: waiting requests fail, its sessions are forgotten. */
  forget(deviceId: string): void {
    const entry = this.devices.get(deviceId);
    entry?.control.close("The device was revoked.");
    for (const stream of entry?.sessions.values() ?? []) stream.abandon();
    this.devices.delete(deviceId);
  }

  /** The device's run of a session, if the orchestrator has one (no new stream). */
  existingSession(deviceId: string, sessionId: string): RemoteSessionStream | undefined {
    return this.devices.get(deviceId)?.sessions.get(sessionId);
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
    if (channel.kind === "control") return this.openControl(device, framed, read.minor);
    if (channel.kind === "transfer") {
      if (!this.options.onTransferChannel) return framed.finish({ type: "refuse", reason: "unknown_transfer", message: "No such transfer on this orchestrator." });
      return this.options.onTransferChannel(device, framed, read.minor, channel.transferId, (link) => this.track(link), (link) => this.links.delete(link));
    }
    if (channel.kind === "model") {
      if (!this.options.onModelChannel) return framed.finish({ type: "refuse", reason: "not_allowed", message: "This orchestrator offers no models." });
      return this.options.onModelChannel(device, framed, read.minor, (link) => this.track(link), (link) => this.links.delete(link));
    }

    const { sessions } = this.entry(device.id);
    if (!sessions.has(channel.sessionId) && sessions.size >= LIMITS.sessions) {
      return framed.finish({ type: "refuse", reason: "busy", message: "Too many sessions of this device." });
    }
    // A run this orchestrator does not know (it restarted, or forgot the run at its exit) goes on from what the runner has.
    const unknown = !sessions.has(channel.sessionId);
    const stream = this.session(device.id, channel.sessionId, channel.received);
    // A newer connection of the same session wins: the old one is usually one the network dropped silently.
    stream.link?.close("replaced");
    framed.send({ type: "welcome", kind: "session", minor: read.minor, received: stream.received });
    framed.maxFrameBytes = CHANNELS.session.maxFrameBytes;
    const link: Link<SessionToOrchestrator> = this.track(
      new Link(framed, {
        schema: CHANNELS.session.toOrchestrator,
        timing: this.options.timing ?? {},
        onMessage: (message) => stream.receive(message),
        onClose: () => {
          stream.detach(link);
          this.links.delete(link);
        },
      }),
    );
    try {
      stream.attach(link, channel.received);
    } catch {
      link.close("protocol_error", "The runner reports commands this orchestrator never sent.");
      return;
    }
    if (unknown) this.options.onUnknownRun?.(device.id, channel.sessionId);
  }

  private openControl(device: DeviceRecord, framed: FramedSocket, minor: number): void {
    const { control } = this.entry(device.id);
    framed.send({ type: "welcome", kind: "control", minor });
    framed.maxFrameBytes = CHANNELS.control.maxFrameBytes;
    // What belongs to this connection alone (the renewal, whose proof is bound to it) ends with it.
    const ended = new AbortController();
    const link: Link<ControlToOrchestrator> = this.track(
      new Link(framed, {
        schema: CHANNELS.control.toOrchestrator,
        timing: this.options.timing ?? {},
        onMessage: (message) => control.receive(message),
        onClose: () => {
          ended.abort();
          control.detach(link);
          this.links.delete(link);
        },
      }),
    );
    // The device's newest control connection wins: the old one is usually a connection the network dropped silently.
    const previous = control.online ? control.socket : undefined;
    control.attach(link, minor);
    if (previous) for (const other of this.links) if (other.socket === previous) other.close("replaced");
    this.renewIfDue(device.id, framed.socket, control, minor, ended.signal);
  }

  private track<L extends Link<{ type: string }>>(link: L): L {
    this.links.add(link);
    return link;
  }

  /**
   * The certificate this connection showed is past two thirds of its life: a
   * new key, proven on this connection, and a new certificate. A connection
   * that drops ends its renewal; the next one starts afresh.
   */
  private renewIfDue(deviceId: string, socket: TLSSocket, control: DeviceControl, minor: number, signal: AbortSignal): void {
    const peer = socket.getPeerX509Certificate();
    const renew = this.options.renew;
    if (!renew || !peer || !renewalDue(peer) || !methodAvailable("device.key", minor)) return;
    void (async () => {
      const key = await control.request("device.key", {}, 60_000, signal);
      const certificate = renew(deviceId, socket, key.publicKey, key.proof);
      await control.request("device.certificate", { certificate }, 60_000, signal);
    })().catch(() => {
      if (!signal.aborted) this.options.log?.warn("A device certificate could not be renewed; it is tried again on the next connection.");
    });
  }

  /** The orchestrator stops: every link drops and every waiting request fails. */
  close(): void {
    for (const link of this.links) link.destroy();
    this.links.clear();
    for (const { control } of this.devices.values()) control.close("The orchestrator stopped.");
  }
}
