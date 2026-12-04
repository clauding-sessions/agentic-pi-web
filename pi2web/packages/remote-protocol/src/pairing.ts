// The pairing connection (T12.2): its own listener, which runs only while an
// invitation is open and asks for no client certificate. The runner checks
// the listener's key against the pin in the invitation before it sends
// anything, then:
//
//   runner       → pair (code, name, public key, proof of possession)
//   orchestrator → pending            (the code was right; waiting for the admin)
//   orchestrator → paired | refuse    (certificate and addresses, or why not)
//
// Both sides show a verification code derived from the TLS connection; the
// admin confirms it in Settings › Remote before the CA signs anything.
import { z } from "zod";
import { MessageTextSchema, SoftwareSchema, TokenIdSchema } from "./common.ts";
import { ProtocolVersionSchema } from "./version.ts";

const base64url = (min: number, max: number) => z.string().regex(/^[A-Za-z0-9_-]+$/).min(min).max(max);

/** 16 random bytes, base64url (128 bits; PLAN §7.4). */
export const PairingCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
/** SHA-256 of a SubjectPublicKeyInfo, base64url. */
export const KeyPinSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** An Ed25519 SubjectPublicKeyInfo (44 bytes DER), base64url. */
export const PublicKeySchema = base64url(40, 200);
/** An Ed25519 signature (64 bytes), base64url. */
export const SignatureSchema = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
/** The device's name as its user chose it; shown in the device list. */
export const DeviceNameSchema = z.string().min(1).max(64).regex(/^[^\p{Cc}\p{Cf}]+$/u, "printable text");
export const CertificatePemSchema = z
  .string()
  .max(8192)
  .regex(/^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n?$/);

/** Where the orchestrator's remote listener answers: an IP literal and a port. */
export const ListenerAddressSchema = z.strictObject({
  host: z.string().min(2).max(64).regex(/^[0-9a-fA-F.:]+$/),
  port: z.number().int().min(1).max(65535),
});

export const PairRequestSchema = z.strictObject({
  type: z.literal("pair"),
  protocol: ProtocolVersionSchema,
  software: SoftwareSchema,
  code: PairingCodeSchema,
  name: DeviceNameSchema,
  publicKey: PublicKeySchema,
  /** Signature over the TLS exporter value of this connection, with the key above. */
  proof: SignatureSchema,
});

export const PairPendingSchema = z.strictObject({ type: z.literal("pending") });

export const PairedSchema = z.strictObject({
  type: z.literal("paired"),
  deviceId: TokenIdSchema,
  certificate: CertificatePemSchema,
  addresses: z.array(ListenerAddressSchema).min(1).max(8),
});

export const PAIRING_REFUSE_REASONS = [
  "version",
  // The code matches no open invitation (also once it expired or was used).
  "code",
  "expired",
  // The admin rejected the pairing in Settings › Remote.
  "rejected",
  "protocol_error",
] as const;

export const PairingRefuseSchema = z.strictObject({
  type: z.literal("refuse"),
  reason: z.enum(PAIRING_REFUSE_REASONS),
  message: MessageTextSchema,
  update: z.enum(["orchestrator", "runner"]).optional(),
});

export const PairingReplySchema = z.discriminatedUnion("type", [PairPendingSchema, PairedSchema, PairingRefuseSchema]);

export type PairRequest = z.infer<typeof PairRequestSchema>;
export type Paired = z.infer<typeof PairedSchema>;
export type PairingRefuse = z.infer<typeof PairingRefuseSchema>;
export type PairingReply = z.infer<typeof PairingReplySchema>;
export type ListenerAddress = z.infer<typeof ListenerAddressSchema>;
