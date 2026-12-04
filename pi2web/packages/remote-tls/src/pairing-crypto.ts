// What ties a pairing (and a renewal) to one TLS connection: the exporter
// value both ends derive from it (RFC 8446 §7.5). The runner signs it with
// its new key, which proves it holds that key on this very connection (no CSR
// needed), and both sides derive the verification code from it, so a code
// seen on one connection says nothing about another.
import { createHash, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import type { TLSSocket } from "node:tls";
import { spkiDer } from "./certificates.ts";

const EXPORTER_LABEL = "EXPORTER-pi2web-remote";
const EXPORTER_BYTES = 32;

export type ProofPurpose = "pair" | "renew";

export function exporterValue(socket: TLSSocket): Buffer {
  // TLS 1.3 treats a missing context as an empty one (RFC 8446 §7.5).
  return socket.exportKeyingMaterial(EXPORTER_BYTES, EXPORTER_LABEL, Buffer.alloc(0));
}

function proofMessage(exporter: Buffer, purpose: ProofPurpose): Buffer {
  return Buffer.concat([Buffer.from(`pi2web ${purpose} v1\0`), exporter]);
}

export function signProof(privateKey: KeyObject, exporter: Buffer, purpose: ProofPurpose): string {
  return sign(null, proofMessage(exporter, purpose), privateKey).toString("base64url");
}

/** The public key the proof was made with, or undefined when the key is not Ed25519 or the proof does not hold. */
export function verifyProof(publicKey: string, proof: string, exporter: Buffer, purpose: ProofPurpose): KeyObject | undefined {
  let key: KeyObject;
  try {
    key = createPublicKey({ key: Buffer.from(publicKey, "base64url"), format: "der", type: "spki" });
  } catch {
    return undefined;
  }
  if (key.asymmetricKeyType !== "ed25519") return undefined;
  // Only the canonical encoding: the device list keys on exactly these bytes.
  if (!spkiDer(key).equals(Buffer.from(publicKey, "base64url"))) return undefined;
  return verify(null, proofMessage(exporter, purpose), key, Buffer.from(proof, "base64url")) ? key : undefined;
}

export function encodePublicKey(publicKey: KeyObject): string {
  return spkiDer(publicKey).toString("base64url");
}

/**
 * Eight digits both screens show, e.g. `4821 0937`. They match only when both
 * ends saw the same listener key, the same device key and the same TLS
 * connection: a stolen invitation used by someone else shows other digits.
 */
export function verificationCode(listenerKey: KeyObject, deviceKey: KeyObject, exporter: Buffer): string {
  const hash = createHash("sha256");
  for (const part of [Buffer.from("pi2web verification v1"), spkiDer(listenerKey), spkiDer(deviceKey), exporter]) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(part.length);
    hash.update(length).update(part);
  }
  const digits = String(hash.digest().readUInt32BE(0) % 100_000_000).padStart(8, "0");
  return `${digits.slice(0, 4)} ${digits.slice(4)}`;
}
