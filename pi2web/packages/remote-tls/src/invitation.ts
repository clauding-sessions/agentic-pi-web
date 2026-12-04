// The invitation as the admin passes it to the remote PC: one line of text
// (also shown as a QR code in Settings › Remote), `p2w-invite:` and base64url
// JSON. It carries where to pair, the listener's key pin, the one-time code
// and the expiry. The orchestrator keeps only a hash of the code.
import { z } from "zod";
import { KeyPinSchema, ListenerAddressSchema, PairingCodeSchema, type ListenerAddress } from "@pi2web/remote-protocol";

const PREFIX = "p2w-invite:";

const InvitationSchema = z.strictObject({
  v: z.literal(1),
  /** The pairing listener's addresses (LAN, WireGuard), tried in order. */
  addresses: z.array(ListenerAddressSchema).min(1).max(8),
  pin: KeyPinSchema,
  code: PairingCodeSchema,
  expiresAt: z.iso.datetime(),
});

export type Invitation = z.infer<typeof InvitationSchema>;

export function encodeInvitation(invitation: Invitation): string {
  return `${PREFIX}${Buffer.from(JSON.stringify(invitation)).toString("base64url")}`;
}

export class InvitationError extends Error {
  override name = "InvitationError";
}

export function decodeInvitation(text: string, now: Date = new Date()): Invitation {
  const trimmed = text.trim();
  if (!trimmed.startsWith(PREFIX) || trimmed.length > 4096) throw new InvitationError("This is not a Pi2Web invitation.");
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(trimmed.slice(PREFIX.length), "base64url").toString("utf8"));
  } catch {
    throw new InvitationError("The invitation is damaged; copy it again.");
  }
  const parsed = InvitationSchema.safeParse(json);
  if (!parsed.success) throw new InvitationError("The invitation is damaged or from another version; create a new one.");
  if (Date.parse(parsed.data.expiresAt) <= now.getTime()) throw new InvitationError("The invitation has expired; create a new one.");
  return parsed.data;
}

export function formatAddress(address: ListenerAddress): string {
  return address.host.includes(":") ? `[${address.host}]:${address.port}` : `${address.host}:${address.port}`;
}
