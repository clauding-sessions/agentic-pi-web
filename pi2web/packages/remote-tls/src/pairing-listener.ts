// The pairing listener (threat model §5.3): its own port, which is open only
// while an invitation is. It asks for no client certificate; the main
// listener never accepts a connection without one. A connection here can do
// exactly one thing: present a code, a name, a public key and proof of that
// key, and then wait for the admin.
import type { KeyObject } from "node:crypto";
import { createServer, type Server, type TLSSocket } from "node:tls";
import {
  LIMITS,
  PROTOCOL_VERSION,
  PairRequestSchema,
  ProtocolVersionSchema,
  checkPeerVersion,
  type ListenerAddress,
  type PairingRefuse,
} from "@pi2web/remote-protocol";
import { z } from "zod";
import type { AuditLog } from "./audit.ts";
import { newDeviceId, type DeviceStore } from "./device-store.ts";
import { FramedSocket } from "./framed.ts";
import type { InvitationBook } from "./invitations.ts";
import type { OrchestratorPki } from "./orchestrator-pki.ts";
import { exporterValue, verificationCode, verifyProof } from "./pairing-crypto.ts";
import { TLS_BASE, closeTls, limitConnections, listenTls } from "./tls-server.ts";

export interface PairingListenerOptions {
  pki: OrchestratorPki;
  devices: DeviceStore;
  invitations: InvitationBook;
  audit: AuditLog;
  /** Where paired runners connect afterwards: the main listener's addresses. */
  listenerAddresses: () => ListenerAddress[];
  /** Pairing on fewer addresses per peer than the main listener: one runner pairs at a time. */
  maxPerAddress?: number;
}

const refusal = (reason: PairingRefuse["reason"], message: string, update?: PairingRefuse["update"]): PairingRefuse => ({
  type: "refuse",
  reason,
  message,
  ...(update ? { update } : {}),
});

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export class PairingListener {
  private readonly options: PairingListenerOptions;
  private servers: Server[] = [];
  private readonly sockets = new Set<TLSSocket>();

  constructor(options: PairingListenerOptions) {
    this.options = options;
  }

  get listening(): boolean {
    return this.servers[0]?.listening ?? false;
  }

  /**
   * Listens on the first host (rejects when it cannot) and on the others where it can (a WireGuard address
   * whose tunnel is down is left out); all on one port. Resolves with the addresses it listens on.
   */
  async start(hosts: readonly string[], port: number): Promise<{ host: string; port: number }[]> {
    if (this.servers.length > 0) throw new Error("The pairing listener already runs.");
    const [first, ...others] = hosts;
    if (!first) throw new Error("The pairing listener needs an address.");
    const primary = this.createServer();
    this.servers = [primary];
    let address: { host: string; port: number };
    try {
      address = await listenTls(primary, first, port);
    } catch (error) {
      this.servers = [];
      throw error;
    }
    const addresses = [address];
    for (const host of others) {
      const server = this.createServer();
      const extra = await listenTls(server, host, address.port).catch(() => undefined);
      if (!extra) continue;
      // Stopped meanwhile: this one goes too.
      if (this.servers[0] !== primary) {
        await closeTls(server);
        return addresses;
      }
      this.servers.push(server);
      addresses.push(extra);
    }
    return addresses;
  }

  private createServer(): Server {
    const { key, cert } = this.options.pki.tlsCredentials();
    const server = createServer({ ...TLS_BASE, key, cert, requestCert: false });
    limitConnections(server, this.options.maxPerAddress ?? 4);
    server.on("secureConnection", (socket: TLSSocket) => {
      this.sockets.add(socket);
      socket.once("close", () => this.sockets.delete(socket));
      void this.handle(socket).catch(() => socket.destroy());
    });
    server.on("tlsClientError", () => undefined);
    return server;
  }

  /** Stops accepting. A pairing that waits for the admin keeps its connection unless `all`. */
  async stop(all = false): Promise<void> {
    const servers = this.servers;
    this.servers = [];
    if (servers.length === 0) return;
    if (all) for (const socket of this.sockets) socket.destroy();
    const closed = Promise.all(servers.map((server) => closeTls(server)));
    if (all || this.sockets.size === 0) await closed;
  }

  private async handle(socket: TLSSocket): Promise<void> {
    const { audit, invitations } = this.options;
    const address = socket.remoteAddress ?? "unknown";
    const framed = new FramedSocket(socket, LIMITS.handshakeFrameBytes);
    const text = await framed.next(10_000);
    if (text === null) return;
    const json = parseJson(text);
    // The version first, so a runner of another major version learns which side to update.
    const head = z.looseObject({ type: z.literal("pair"), protocol: ProtocolVersionSchema }).safeParse(json);
    if (!head.success) return framed.finish(refusal("protocol_error", "Expected a pairing request."));
    const version = checkPeerVersion("orchestrator", head.data.protocol, PROTOCOL_VERSION);
    if (!version.ok) {
      audit.record("pairing.refused", { reason: "version", address });
      return framed.finish(refusal("version", version.message, version.update));
    }
    const request = PairRequestSchema.safeParse(json);
    if (!request.success) return framed.finish(refusal("protocol_error", "Invalid pairing request."));

    const invitation = invitations.match(request.data.code);
    if (!invitation) {
      audit.record("pairing.refused", { reason: "code", address });
      return framed.finish(refusal("code", "The code matches no open invitation."));
    }
    const exporter = exporterValue(socket);
    const deviceKey = verifyProof(request.data.publicKey, request.data.proof, exporter, "pair");
    if (!deviceKey) {
      invitations.spoil(invitation.id);
      audit.record("pairing.refused", { reason: "proof", address, invitation: invitation.id });
      return framed.finish(refusal("protocol_error", "The proof of the device key does not hold."));
    }
    const verification = verificationCode(this.options.pki.listenerPublicKey, deviceKey, exporter);
    const name = request.data.name;
    const claimed = invitations.claim(invitation.id, {
      name,
      verification,
      address,
      confirm: () => this.confirm(framed, invitation.id, name, deviceKey),
      refuse: (reason) => {
        audit.record(`pairing.${reason}`, { invitation: invitation.id, name, address });
        framed.finish(refusal(reason, reason === "expired" ? "The invitation expired before it was confirmed." : "The pairing was rejected on the orchestrator."));
      },
    });
    if (!claimed) return framed.finish(refusal("code", "The code matches no open invitation."));
    audit.record("pairing.claimed", { invitation: invitation.id, name, address, verification });
    socket.once("close", () => {
      if (invitations.list().some((entry) => entry.id === invitation.id && entry.state === "claimed")) {
        invitations.abandon(invitation.id);
        audit.record("pairing.abandoned", { invitation: invitation.id, name, address });
      }
    });
    framed.send({ type: "pending" });
    // The runner says nothing more; anything it sends now is a protocol error.
    void framed.next(24 * 60 * 60_000).then((extra) => {
      if (extra !== null) socket.destroy();
    });
  }

  private confirm(framed: FramedSocket, invitationId: string, name: string, deviceKey: KeyObject): { ok: true; deviceId: string } | { ok: false; message: string } {
    if (framed.socket.destroyed) return { ok: false, message: "The remote PC is no longer connected; create a new invitation." };
    const deviceId = newDeviceId();
    const issued = this.options.pki.issueDeviceCertificate(deviceId, deviceKey);
    this.options.devices.add({ id: deviceId, name, fingerprint: issued.fingerprint, notAfter: issued.notAfter });
    this.options.audit.record("pairing.confirmed", { invitation: invitationId, deviceId, name });
    framed.finish({ type: "paired", deviceId, certificate: issued.certificate, addresses: this.options.listenerAddresses() });
    return { ok: true, deviceId };
  }

  async close(): Promise<void> {
    await this.stop(true);
  }
}
