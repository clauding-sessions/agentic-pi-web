// The orchestrator's device list, `<state>/remote/devices.json`. It is the
// revocation list too (threat model §5.2): after the TLS handshake the
// listener looks the client certificate's fingerprint up here and closes the
// connection unless the device is active and the certificate is one it
// issued and has not yet expired. Revoking a device is one write; no CRL.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { DeviceNameSchema } from "@pi2web/remote-protocol";
import { readJsonFile, writeJsonFile } from "./private-files.ts";

const CertificateEntrySchema = z.strictObject({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/), notAfter: z.iso.datetime() });

const DeviceSchema = z.strictObject({
  id: z.string().regex(/^d-[\w-]{12}$/),
  name: DeviceNameSchema,
  state: z.enum(["active", "revoked"]),
  pairedAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().optional(),
  lastSeenAt: z.iso.datetime().optional(),
  /** The device's certificates: the current one, and the one before it until it expires (renewal). */
  certificates: z.array(CertificateEntrySchema).max(2),
});

const DevicesFileSchema = z.strictObject({ version: z.literal(1), devices: z.array(DeviceSchema).max(1000) });

export type DeviceRecord = z.infer<typeof DeviceSchema>;

export type Authorization = { ok: true; device: DeviceRecord } | { ok: false; reason: "unknown" | "revoked" | "expired"; deviceId?: string };

/** lastSeenAt is written at most this often per device. */
const SEEN_RESOLUTION_MS = 60_000;

export function newDeviceId(): string {
  return `d-${randomBytes(9).toString("base64url")}`;
}

export class DeviceStore {
  private readonly path: string;
  private readonly now: () => Date;
  private devices: DeviceRecord[];

  constructor(dir: string, options: { now?: () => Date } = {}) {
    this.path = join(dir, "devices.json");
    this.now = options.now ?? (() => new Date());
    this.devices = readJsonFile(this.path, DevicesFileSchema)?.devices ?? [];
  }

  private save(): void {
    writeJsonFile(this.path, { version: 1, devices: this.devices });
  }

  list(): DeviceRecord[] {
    return this.devices.map((device) => structuredClone(device));
  }

  get(id: string): DeviceRecord | undefined {
    const device = this.devices.find((entry) => entry.id === id);
    return device && structuredClone(device);
  }

  add(entry: { id: string; name: string; fingerprint: string; notAfter: string }): DeviceRecord {
    const device: DeviceRecord = {
      id: entry.id,
      name: entry.name,
      state: "active",
      pairedAt: this.now().toISOString(),
      certificates: [{ fingerprint: entry.fingerprint, notAfter: entry.notAfter }],
    };
    this.devices.push(device);
    this.save();
    return structuredClone(device);
  }

  /** A renewed certificate: it and the newest unexpired one before it stay valid. */
  addCertificate(id: string, fingerprint: string, notAfter: string): void {
    const device = this.devices.find((entry) => entry.id === id && entry.state === "active");
    if (!device) throw new Error("No such active device.");
    const now = this.now().getTime();
    const previous = device.certificates.filter((cert) => Date.parse(cert.notAfter) > now).slice(-1);
    device.certificates = [...previous, { fingerprint, notAfter }];
    this.save();
  }

  /** Whether a connection with this client certificate may go past the handshake. */
  authorize(fingerprint: string): Authorization {
    const device = this.devices.find((entry) => entry.certificates.some((cert) => cert.fingerprint === fingerprint));
    if (!device) return { ok: false, reason: "unknown" };
    if (device.state !== "active") return { ok: false, reason: "revoked", deviceId: device.id };
    const cert = device.certificates.find((entry) => entry.fingerprint === fingerprint);
    // OpenSSL checks the validity too; this keeps a certificate dropped by renewal from coming back.
    if (!cert || Date.parse(cert.notAfter) <= this.now().getTime()) return { ok: false, reason: "expired", deviceId: device.id };
    return { ok: true, device: structuredClone(device) };
  }

  revoke(id: string): boolean {
    const device = this.devices.find((entry) => entry.id === id);
    if (!device || device.state === "revoked") return false;
    device.state = "revoked";
    device.revokedAt = this.now().toISOString();
    this.save();
    return true;
  }

  touch(id: string): void {
    const device = this.devices.find((entry) => entry.id === id);
    if (!device) return;
    const now = this.now();
    if (device.lastSeenAt && now.getTime() - Date.parse(device.lastSeenAt) < SEEN_RESOLUTION_MS) return;
    device.lastSeenAt = now.toISOString();
    this.save();
  }
}
