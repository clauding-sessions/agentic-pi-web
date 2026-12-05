// The runner's identity on the remote PC (its own config folder): the device
// key and certificate, and the one orchestrator it belongs to (PLAN §7.11:
// exactly one). Pairing writes the state file last, so a runner is paired
// only once everything is in place; unpairing removes it all.
import { X509Certificate, createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { z } from "zod";
import { DeviceNameSchema, KeyPinSchema, ListenerAddressSchema, type ListenerAddress } from "@pi2web/remote-protocol";
import { AuditLog } from "./audit.ts";
import { commonName, generateKeyPair, renewalDue, spkiDer } from "./certificates.ts";
import { encodePublicKey, exporterValue, signProof } from "./pairing-crypto.ts";
import { ensurePrivateDir, readJsonFile, readPrivateFile, removePrivateFile, writeJsonFile, writePrivateFile } from "./private-files.ts";
import { connectPinned } from "./runner-connect.ts";

const StateSchema = z.strictObject({
  version: z.literal(1),
  deviceId: z.string().regex(/^[\w-]{1,64}$/),
  name: DeviceNameSchema,
  addresses: z.array(ListenerAddressSchema).min(1).max(8),
  pins: z.array(KeyPinSchema).min(1).max(2),
  pairedAt: z.iso.datetime(),
});

export type RunnerPairing = z.infer<typeof StateSchema>;

export class RunnerIdentityError extends Error {
  override name = "RunnerIdentityError";
}

const FILES = { state: "orchestrator.json", key: "device.key", cert: "device.crt", nextKey: "device-next.key" } as const;

const pem = (key: KeyObject) => key.export({ type: "pkcs8", format: "pem" }) as string;

export class RunnerIdentity {
  readonly dir: string;
  readonly audit: AuditLog;

  constructor(dir: string) {
    this.dir = dir;
    ensurePrivateDir(dir);
    this.audit = new AuditLog(join(dir, "audit.jsonl"));
  }

  private file(name: keyof typeof FILES): string {
    return join(this.dir, FILES[name]);
  }

  get pairing(): RunnerPairing | undefined {
    return readJsonFile(this.file("state"), StateSchema);
  }

  /** Writes what a confirmed pairing brought; refuses a certificate that is not for this key. */
  savePairing(pairing: Omit<RunnerPairing, "version" | "pairedAt">, privateKey: KeyObject, certificate: string): RunnerPairing {
    if (this.pairing) throw new RunnerIdentityError("This runner is paired with an orchestrator already; unpair it first.");
    this.checkCertificate(certificate, privateKey, pairing.deviceId);
    writePrivateFile(this.file("key"), pem(privateKey));
    writePrivateFile(this.file("cert"), certificate);
    const state: RunnerPairing = { version: 1, ...pairing, pairedAt: new Date().toISOString() };
    writeJsonFile(this.file("state"), state);
    this.audit.record("paired", { deviceId: pairing.deviceId, name: pairing.name });
    return state;
  }

  private checkCertificate(certificate: string, privateKey: KeyObject, deviceId: string): X509Certificate {
    let x509: X509Certificate;
    try {
      x509 = new X509Certificate(certificate);
    } catch {
      throw new RunnerIdentityError("The orchestrator sent an unreadable certificate.");
    }
    if (!spkiDer(x509.publicKey).equals(spkiDer(createPublicKey(privateKey)))) throw new RunnerIdentityError("The certificate is not for this device's key.");
    if (commonName(x509) !== deviceId) throw new RunnerIdentityError("The certificate names another device.");
    return x509;
  }

  private credentials(): { key: string; cert: string; pairing: RunnerPairing } {
    const pairing = this.pairing;
    const key = readPrivateFile(this.file("key"));
    const cert = readPrivateFile(this.file("cert"));
    if (!pairing || key === undefined || cert === undefined) throw new RunnerIdentityError("This runner is not paired; run pi2web-runner pair with an invitation.");
    return { key, cert, pairing };
  }

  /** A connection to the orchestrator with the device certificate, trying its addresses in order. */
  async connect(timeoutMs?: number): Promise<{ socket: TLSSocket; pin: string; peerKey: KeyObject; address: ListenerAddress }> {
    const { key, cert, pairing } = this.credentials();
    let last: unknown;
    for (const address of pairing.addresses) {
      try {
        return { ...(await connectPinned({ address, pins: pairing.pins, key, cert, ...(timeoutMs ? { timeoutMs } : {}) })), address };
      } catch (error) {
        if (error instanceof Error && error.name === "PinMismatchError") {
          this.audit.record("connection.pin_mismatch", { address: `${address.host}:${address.port}` });
          throw error;
        }
        last = error;
      }
    }
    throw last instanceof Error ? last : new Error("No address of the orchestrator answered.");
  }

  certificateDue(now?: Date): boolean {
    return renewalDue(new X509Certificate(this.credentials().cert), now);
  }

  /** Renewal step 1 (`device.key`): a new key, proven on the control connection it was asked on. */
  prepareRenewal(control: TLSSocket): { publicKey: string; proof: string } {
    this.credentials();
    const keys = generateKeyPair();
    writePrivateFile(this.file("nextKey"), pem(keys.privateKey));
    return { publicKey: encodePublicKey(keys.publicKey), proof: signProof(keys.privateKey, exporterValue(control), "renew") };
  }

  /** Renewal step 2 (`device.certificate`): the certificate must be for the new key; then it replaces the old pair. */
  installCertificate(certificate: string): void {
    const { pairing } = this.credentials();
    const next = readPrivateFile(this.file("nextKey"));
    if (next === undefined) throw new RunnerIdentityError("No renewal is in progress.");
    const privateKey = createPrivateKey(next);
    const x509 = this.checkCertificate(certificate, privateKey, pairing.deviceId);
    writePrivateFile(this.file("cert"), certificate);
    writePrivateFile(this.file("key"), next);
    removePrivateFile(this.file("nextKey"));
    this.audit.record("certificate.renewed", { deviceId: pairing.deviceId, notAfter: new Date(x509.validTo).toISOString() });
  }

  /** `listener.pins`: accepted only if the key of the connection it came on stays pinned, so one message cannot lock the runner out. */
  setPins(pins: string[], currentPin: string): void {
    const { pairing } = this.credentials();
    if (!pins.includes(currentPin)) throw new RunnerIdentityError("The new pins must include the key of this connection.");
    writeJsonFile(this.file("state"), { ...pairing, pins });
    this.audit.record("listener.pins", { pins: pins.join(",") });
  }

  /** Another address of the orchestrator, tried first from now on (its WireGuard address, T12.6); false when not paired. */
  addAddress(address: ListenerAddress): boolean {
    const pairing = this.pairing;
    if (!pairing) return false;
    const others = pairing.addresses.filter((a) => a.host !== address.host || a.port !== address.port);
    writeJsonFile(this.file("state"), { ...pairing, addresses: [address, ...others].slice(0, 8) });
    this.audit.record("address.added", { address: `${address.host}:${address.port}` });
    return true;
  }

  /** Forgets the orchestrator: key, certificate and state go; the audit log stays. */
  unpair(): boolean {
    const pairing = this.pairing;
    for (const name of ["state", "cert", "key", "nextKey"] as const) removePrivateFile(this.file(name));
    if (pairing) this.audit.record("unpaired", { deviceId: pairing.deviceId });
    return pairing !== undefined;
  }
}
