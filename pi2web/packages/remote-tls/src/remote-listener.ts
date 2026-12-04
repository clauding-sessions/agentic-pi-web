// The main remote listener (threat model §5.1, §5.2). OpenSSL refuses every
// connection without a client certificate from the device CA, an expired one
// and TLS below 1.3, all in the handshake (`rejectUnauthorized: true`). What
// OpenSSL cannot know, the device list decides right after the handshake,
// before a single byte is read or written: an unknown, revoked or superseded
// certificate closes the connection. Only then does the protocol start.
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
  private readonly connections = new Map<string, Set<TLSSocket>>();
  private readonly lastHandshakeAudit = new Map<string, number>();
  address: { host: string; port: number } | undefined;

  constructor(options: RemoteListenerOptions) {
    this.options = options;
  }

  get listening(): boolean {
    return this.server?.listening ?? false;
  }

  async start(host: string, port: number): Promise<{ host: string; port: number }> {
    if (this.server) throw new Error("The remote listener already runs.");
    const server = createServer({ ...TLS_BASE, ...this.options.pki.tlsCredentials(), requestCert: true, rejectUnauthorized: true });
    limitConnections(server);
    server.on("secureConnection", (socket: TLSSocket) => this.accept(socket));
    server.on("tlsClientError", (error: NodeJS.ErrnoException, socket: TLSSocket) => this.handshakeFailed(error, socket));
    this.server = server;
    try {
      this.address = await listenTls(server, host, port);
    } catch (error) {
      this.server = undefined;
      throw error;
    }
    return this.address;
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
    this.server?.setSecureContext({ minVersion: "TLSv1.3", ...this.options.pki.tlsCredentials() });
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.address = undefined;
    for (const sockets of this.connections.values()) for (const socket of sockets) socket.destroy();
    this.connections.clear();
    if (server) await closeTls(server);
  }
}
