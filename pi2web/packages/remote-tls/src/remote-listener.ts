// The main remote listener (threat model §5.1, §5.2). OpenSSL refuses every
// connection without a client certificate from the device CA, an expired one
// and TLS below 1.3, all in the handshake (`rejectUnauthorized: true`). What
// OpenSSL cannot know, the device list decides right after the handshake,
// before a single byte is read or written: an unknown, revoked or superseded
// certificate closes the connection. Only then does the protocol start.
import type { Socket } from "node:net";
import { createServer, type Server, type TLSSocket } from "node:tls";
import type { AuditLog } from "./audit.ts";
import { certificateFingerprint } from "./certificates.ts";
import type { Authorization, DeviceRecord, DeviceStore } from "./device-store.ts";
import type { OrchestratorPki } from "./orchestrator-pki.ts";
import { TLS_BASE, closeTls, limitConnections, listenTls } from "./tls-server.ts";

export interface RemoteListenerOptions {
  pki: OrchestratorPki;
  devices: DeviceStore;
  audit: AuditLog;
  /** An authenticated connection of an active device; the protocol (hello, channels) starts here. */
  onConnection(device: DeviceRecord, socket: TLSSocket): void;
}

/** Handshake failures are audited at most this often per address: scanners must not flood the log. */
const HANDSHAKE_AUDIT_INTERVAL_MS = 60_000;

export class RemoteListener {
  private readonly options: RemoteListenerOptions;
  private server: Server | undefined;
  /** Further addresses on the same port (the WireGuard address, T12.6). */
  private extra: Server[] = [];
  /** The TCP connections of each server, handshakes included. */
  private readonly raw = new WeakMap<Server, Set<Socket>>();
  private readonly connections = new Map<string, Set<TLSSocket>>();
  private readonly lastHandshakeAudit = new Map<string, number>();
  address: { host: string; port: number } | undefined;
  /** Every address it listens on, the first one first. */
  addresses: { host: string; port: number }[] = [];

  constructor(options: RemoteListenerOptions) {
    this.options = options;
  }

  get listening(): boolean {
    return this.server?.listening ?? false;
  }

  async start(host: string, port: number): Promise<{ host: string; port: number }> {
    if (this.server) throw new Error("The remote listener already runs.");
    const server = this.createServer();
    this.server = server;
    try {
      this.address = await listenTls(server, host, port);
    } catch (error) {
      this.server = undefined;
      throw error;
    }
    this.addresses = [this.address];
    return this.address;
  }

  /** Listens on one more address, on the same port and with the same checks; rejects when it cannot bind there. */
  async bind(host: string): Promise<void> {
    const port = this.address?.port;
    if (port === undefined || this.addresses.some((a) => a.host === host)) return;
    const server = this.createServer();
    const address = await listenTls(server, host, port);
    if (!this.server) return void (await closeTls(server));
    this.extra.push(server);
    this.addresses.push(address);
  }

  /** Stops listening on a further address; connections that came in on it close. */
  async unbind(host: string): Promise<void> {
    const at = this.addresses.findIndex((a, i) => i > 0 && a.host === host);
    if (at < 1) return;
    const [server] = this.extra.splice(at - 1, 1);
    this.addresses.splice(at, 1);
    if (!server) return;
    // Every connection that came in on it, also one still in its handshake: close waits for them all.
    for (const socket of this.raw.get(server) ?? []) socket.destroy();
    this.raw.delete(server);
    await closeTls(server);
  }

  private createServer(): Server {
    const server = createServer({ ...TLS_BASE, ...this.options.pki.tlsCredentials(), requestCert: true, rejectUnauthorized: true });
    limitConnections(server);
    const raw = new Set<Socket>();
    this.raw.set(server, raw);
    server.on("connection", (socket: Socket) => {
      raw.add(socket);
      socket.once("close", () => raw.delete(socket));
    });
    server.on("secureConnection", (socket: TLSSocket) => this.accept(socket));
    server.on("tlsClientError", (error: NodeJS.ErrnoException, socket: TLSSocket) => this.handshakeFailed(error, socket));
    return server;
  }

  private accept(socket: TLSSocket): void {
    const address = socket.remoteAddress ?? "unknown";
    const peer = socket.getPeerX509Certificate();
    const authorization: Authorization = peer ? this.options.devices.authorize(certificateFingerprint(peer)) : { ok: false, reason: "unknown" };
    if (!authorization.ok) {
      socket.destroy();
      this.options.audit.record("connection.refused", { reason: authorization.reason, address, deviceId: authorization.deviceId ?? null });
      return;
    }
    const { device } = authorization;
    let open = this.connections.get(device.id);
    if (!open) this.connections.set(device.id, (open = new Set()));
    open.add(socket);
    socket.once("close", () => {
      open.delete(socket);
      if (open.size === 0 && this.connections.get(device.id) === open) this.connections.delete(device.id);
    });
    socket.on("error", () => undefined);
    this.options.devices.touch(device.id);
    this.options.onConnection(device, socket);
  }

  private handshakeFailed(error: NodeJS.ErrnoException, socket: TLSSocket): void {
    const address = socket.remoteAddress ?? "unknown";
    const now = Date.now();
    if (now - (this.lastHandshakeAudit.get(address) ?? 0) < HANDSHAKE_AUDIT_INTERVAL_MS) return;
    this.lastHandshakeAudit.set(address, now);
    if (this.lastHandshakeAudit.size > 10_000) this.lastHandshakeAudit.clear();
    this.options.audit.record("connection.refused", { reason: "handshake", address, code: error.code ?? null });
  }

  /** Open connections of a device (control, sessions, transfers). */
  connectionCount(deviceId: string): number {
    return this.connections.get(deviceId)?.size ?? 0;
  }

  /** Revoking takes effect at once: the device list refuses new connections, open ones close now. */
  revoke(deviceId: string): boolean {
    const revoked = this.options.devices.revoke(deviceId);
    for (const socket of this.connections.get(deviceId) ?? []) socket.destroy();
    this.connections.delete(deviceId);
    if (revoked) this.options.audit.record("device.revoked", { deviceId });
    return revoked;
  }

  /** New keys for new connections after a listener key change; open ones keep theirs. */
  reloadCredentials(): void {
    for (const server of [this.server, ...this.extra]) server?.setSecureContext({ minVersion: "TLSv1.3", ...this.options.pki.tlsCredentials() });
  }

  async stop(): Promise<void> {
    const servers = [this.server, ...this.extra];
    this.server = undefined;
    this.extra = [];
    this.address = undefined;
    this.addresses = [];
    for (const sockets of this.connections.values()) for (const socket of sockets) socket.destroy();
    this.connections.clear();
    await Promise.all(servers.map((server) => server && closeTls(server)));
  }
}
