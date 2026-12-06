// The protocol version both ends announce in their hello. A different major
// version is refused with a message that names the side to update; minor
// versions only add, and each side sends a newer message, field or method only
// when the negotiated minor (the lower of the two) has it. There is no fallback
// to an older major version.
import { z } from "zod";

// 1.1 (T12.2): device.key, device.certificate, listener.pins.
// 1.2 (T12.4): sessions.list, session.read, files.list, files.text, files.bytes, git.status, git.diff; the status's rights.
// 1.3 (T12.6): the model channel, `models` in session.start (model.ts).
// 1.4 (T12.7): maintenance.pi, maintenance.run, transfers to the runner, `install` in the status (maintenance.ts).
// 1.5 (T14.11): session.title (session-methods.ts).
export const PROTOCOL_VERSION = { major: 1, minor: 6 } as const;

export const ProtocolVersionSchema = z.strictObject({
  major: z.number().int().min(0).max(65535),
  minor: z.number().int().min(0).max(65535),
});
export type ProtocolVersion = z.infer<typeof ProtocolVersionSchema>;

export type Role = "orchestrator" | "runner";

export type VersionCheck =
  | { ok: true; minor: number }
  | { ok: false; update: Role; message: string };

export function formatVersion(version: ProtocolVersion): string {
  return `${version.major}.${version.minor}`;
}

export function otherRole(role: Role): Role {
  return role === "runner" ? "orchestrator" : "runner";
}

/** Compares the peer's version with ours; `self` is the role of the side that checks. */
export function checkPeerVersion(self: Role, peer: ProtocolVersion, local: ProtocolVersion = PROTOCOL_VERSION): VersionCheck {
  if (peer.major === local.major) return { ok: true, minor: Math.min(peer.minor, local.minor) };
  const peerRole = otherRole(self);
  const update = peer.major > local.major ? self : peerRole;
  return {
    ok: false,
    update,
    message: `Protocol ${formatVersion(peer)} of the ${peerRole} does not match ${formatVersion(local)} of this ${self}: update the ${update}.`,
  };
}
