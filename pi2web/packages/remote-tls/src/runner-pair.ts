// `pi2web-runner pair <invitation>` (T12.3 adds the command): a new device
// key, a connection to the pairing listener whose key matches the
// invitation's pin, the code and proof of the key, then the verification code
// on this screen while the admin compares it on theirs.
import { LIMITS, PROTOCOL_VERSION, PairingReplySchema, parseMessage, type PairingRefuse } from "@pi2web/remote-protocol";
import { generateKeyPair } from "./certificates.ts";
import { FramedSocket } from "./framed.ts";
import { decodeInvitation } from "./invitation.ts";
import { encodePublicKey, exporterValue, signProof, verificationCode } from "./pairing-crypto.ts";
import { PinMismatchError, connectPinned } from "./runner-connect.ts";
import { RunnerIdentityError, type RunnerIdentity, type RunnerPairing } from "./runner-identity.ts";

export class PairingError extends Error {
  override name = "PairingError";
  readonly reason: PairingRefuse["reason"] | "unreachable" | "pin_mismatch" | "timeout";
  constructor(reason: PairingError["reason"], message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface PairOptions {
  invitation: string;
  name: string;
  software: string;
  /** Shows the verification code; the admin confirms the same digits on the orchestrator. */
  onVerification(code: string): void;
  now?: Date;
}

/** Slack after the invitation's expiry: the orchestrator's refusal arrives a moment later. */
const EXPIRY_SLACK_MS = 30_000;

export async function pairRunner(identity: RunnerIdentity, options: PairOptions): Promise<RunnerPairing> {
  if (identity.pairing) throw new RunnerIdentityError("This runner is paired with an orchestrator already; unpair it first.");
  const invitation = decodeInvitation(options.invitation, options.now);
  const keys = generateKeyPair();

  let connection: Awaited<ReturnType<typeof connectPinned>> | undefined;
  let reached = "";
  for (const address of invitation.addresses) {
    try {
      connection = await connectPinned({ address, pins: [invitation.pin] });
      reached = address.host;
      break;
    } catch (error) {
      if (error instanceof PinMismatchError) {
        identity.audit.record("pairing.pin_mismatch", { address: `${address.host}:${address.port}` });
        throw new PairingError("pin_mismatch", error.message);
      }
    }
  }
  if (!connection) throw new PairingError("unreachable", "No address in the invitation answered.");

  const { socket, peerKey } = connection;
  const framed = new FramedSocket(socket, LIMITS.handshakeFrameBytes);
  const exporter = exporterValue(socket);
  try {
    framed.send({
      type: "pair",
      protocol: PROTOCOL_VERSION,
      software: options.software,
      code: invitation.code,
      name: options.name,
      publicKey: encodePublicKey(keys.publicKey),
      proof: signProof(keys.privateKey, exporter, "pair"),
    });
    const waitMs = Date.parse(invitation.expiresAt) - Date.now() + EXPIRY_SLACK_MS;
    for (let shown = false; ; ) {
      const text = await framed.next(shown ? waitMs : 15_000);
      if (text === null) throw new PairingError("timeout", "The orchestrator closed the pairing before it was confirmed.");
      const reply = parseMessage(PairingReplySchema, text);
      if (!reply.ok) throw new PairingError("protocol_error", reply.message);
      const message = reply.message;
      if (message.type === "refuse") {
        identity.audit.record("pairing.refused", { reason: message.reason });
        throw new PairingError(message.reason, message.message);
      }
      if (message.type === "pending" && !shown) {
        options.onVerification(verificationCode(peerKey, keys.publicKey, exporter));
        shown = true;
        continue;
      }
      if (message.type !== "paired" || !shown) throw new PairingError("protocol_error", "Unexpected pairing reply.");
      // The host that answered here is tried first from now on: a PC that paired through the tunnel (T12.6)
      // does not wait for the orchestrator's LAN address, out of its reach, on every connect (T12.8/2).
      const addresses = [...message.addresses.filter((a) => a.host === reached), ...message.addresses.filter((a) => a.host !== reached)];
      return identity.savePairing(
        { deviceId: message.deviceId, name: options.name, addresses, pins: [invitation.pin] },
        keys.privateKey,
        message.certificate,
      );
    }
  } finally {
    socket.destroy();
  }
}
