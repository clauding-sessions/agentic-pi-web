// The orchestrator's side of remote, put together: keys, device list, audit,
// invitations, the main listener and the pairing listener, which runs only
// while an invitation is open. Settings › Remote (modules/remote) drives it.
import type { TLSSocket } from "node:tls";
import { join } from "node:path";
import type { ListenerAddress } from "@pi2web/remote-protocol";
import { checkListenAddress } from "./addresses.ts";
import { AuditLog } from "./audit.ts";
import { DeviceStore, type DeviceRecord } from "./device-store.ts";
import { encodeInvitation } from "./invitation.ts";
import { InvitationBook, INVITATION_MAX_MS } from "./invitations.ts";
import { OrchestratorPki } from "./orchestrator-pki.ts";
import { exporterValue, verifyProof } from "./pairing-crypto.ts";
import { PairingListener } from "./pairing-listener.ts";
import { RemoteListener } from "./remote-listener.ts";

export interface ListenSettings {
  host: string;
  port: number;
  pairingPort: number;
}

export class RemoteError extends Error {
  override name = "RemoteError";
}

export class OrchestratorRemote {
  readonly pki: OrchestratorPki;
  readonly devices: DeviceStore;
  readonly audit: AuditLog;
  readonly invitations = new InvitationBook();
  readonly listener: RemoteListener;
  private readonly pairing: PairingListener;
  private settings: ListenSettings | undefined;
  private pairingAddress: ListenerAddress | undefined;
  private pairingSync: Promise<void> = Promise.resolve();
  private readonly unsubscribe: () => void;

  constructor(dir: string, options: { onConnection(device: DeviceRecord, socket: TLSSocket): void; now?: () => Date }) {
    this.pki = new OrchestratorPki(dir, options.now ? { now: options.now } : {});
    this.devices = new DeviceStore(dir, options.now ? { now: options.now } : {});
    this.audit = new AuditLog(join(dir, "audit.jsonl"));
    this.listener = new RemoteListener({ pki: this.pki, devices: this.devices, audit: this.audit, onConnection: options.onConnection });
    this.pairing = new PairingListener({
      pki: this.pki,
      devices: this.devices,
      invitations: this.invitations,
      audit: this.audit,
      listenerAddresses: () => (this.listener.address ? [this.listener.address] : []),
    });
    this.unsubscribe = this.invitations.onChange(() => void this.syncPairing());
  }

  get address(): ListenerAddress | undefined {
    return this.listener.address;
  }

  get pairingListening(): boolean {
    return this.pairing.listening;
  }

  async start(settings: ListenSettings): Promise<ListenerAddress> {
    const check = checkListenAddress(settings.host);
    if (!check.ok) throw new RemoteError(check.message);
    if (settings.port !== 0 && settings.port === settings.pairingPort) throw new RemoteError("The pairing port must differ from the remote port.");
    const address = await this.listener.start(settings.host, settings.port);
    this.settings = settings;
    this.audit.record("listener.started", { host: address.host, port: address.port });
    return address;
  }

  async stop(): Promise<void> {
    if (!this.settings) return;
    this.settings = undefined;
    for (const invitation of this.invitations.list()) this.invitations.revoke(invitation.id);
    await this.pairingSync;
    await this.pairing.close();
    this.pairingAddress = undefined;
    await this.listener.stop();
    this.audit.record("listener.stopped");
  }

  /** The pairing listener follows the invitations: up while one is open, down otherwise. */
  private syncPairing(): Promise<void> {
    this.pairingSync = this.pairingSync.then(async () => {
      const settings = this.settings;
      if (settings && this.invitations.hasOpen() && !this.pairing.listening) {
        try {
          this.pairingAddress = await this.pairing.start(settings.host, settings.pairingPort);
        } catch (error) {
          this.audit.record("pairing.listener_failed", { code: (error as NodeJS.ErrnoException).code ?? null });
        }
      } else if (!this.invitations.hasOpen() && this.pairing.listening) {
        await this.pairing.stop();
        this.pairingAddress = undefined;
      }
    });
    return this.pairingSync;
  }

  /** A new invitation as text, valid up to 10 minutes. */
  async createInvitation(ttlMs: number = INVITATION_MAX_MS): Promise<{ id: string; text: string; expiresAt: string }> {
    if (!this.settings) throw new RemoteError("Turn on orchestrator mode first.");
    const created = this.invitations.create(ttlMs);
    await this.syncPairing();
    const pairingAddress = this.pairingAddress;
    if (!pairingAddress) {
      this.invitations.revoke(created.id);
      throw new RemoteError(`The pairing port ${this.settings.pairingPort} cannot be used; choose another.`);
    }
    const expiresAt = created.expiresAt.toISOString();
    const [pin = ""] = this.pki.listenerPins();
    this.audit.record("invitation.created", { invitation: created.id, expiresAt });
    return { id: created.id, expiresAt, text: encodeInvitation({ v: 1, addresses: [pairingAddress], pin, code: created.code, expiresAt }) };
  }

  revokeInvitation(id: string): boolean {
    const revoked = this.invitations.revoke(id);
    if (revoked) this.audit.record("invitation.revoked", { invitation: id });
    return revoked;
  }

  confirmPairing(id: string): { ok: true; deviceId: string } | { ok: false; message: string } {
    return this.invitations.confirm(id);
  }

  rejectPairing(id: string): boolean {
    return this.invitations.reject(id);
  }

  revokeDevice(id: string): boolean {
    return this.listener.revoke(id);
  }

  /**
   * `device.key` answered on `control`, an authenticated connection of this
   * device: the proof must be over that connection, so a key cannot be moved
   * from another one. The old certificate stays valid until it expires.
   */
  renewDevice(deviceId: string, control: TLSSocket, publicKey: string, proof: string): string {
    const device = this.devices.get(deviceId);
    if (!device || device.state !== "active") throw new RemoteError("The device is not active.");
    const key = verifyProof(publicKey, proof, exporterValue(control), "renew");
    if (!key) throw new RemoteError("The proof of the new device key does not hold.");
    const issued = this.pki.issueDeviceCertificate(deviceId, key);
    this.devices.addCertificate(deviceId, issued.fingerprint, issued.notAfter);
    this.audit.record("certificate.renewed", { deviceId, notAfter: issued.notAfter });
    return issued.certificate;
  }

  /** Step 1 of a listener key change; send the returned pins to every runner (`listener.pins`). */
  beginListenerRotation(): string[] {
    const pins = this.pki.beginListenerRotation();
    this.audit.record("listener.rotation_started");
    return pins;
  }

  /** Step 2: new connections get the new key; send the returned pins to every runner. */
  async completeListenerRotation(): Promise<string[]> {
    const pins = this.pki.completeListenerRotation();
    this.listener.reloadCredentials();
    if (this.pairing.listening) {
      await this.pairing.stop();
      this.pairingAddress = undefined;
      await this.syncPairing();
    }
    this.audit.record("listener.rotation_completed");
    return pins;
  }

  async close(): Promise<void> {
    this.unsubscribe();
    await this.stop();
    this.invitations.close();
  }
}
