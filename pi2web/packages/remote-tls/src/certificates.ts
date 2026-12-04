// X.509 certificates with Ed25519, written without a dependency (der.ts).
// Three kinds, told apart by OpenSSL through basic constraints and extended
// key usage: the device CA (signs device certificates only), the listener's
// self-signed server certificate (EKU serverAuth; runners pin its key), and
// device certificates (EKU clientAuth). A device certificate presented as a
// server certificate, or the other way round, fails the handshake.
import { X509Certificate, createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import {
  bitString,
  boolean,
  explicit,
  implicitBytes,
  objectIdentifier,
  octetString,
  sequence,
  set,
  smallInteger,
  time,
  unsignedInteger,
  utf8String,
} from "./der.ts";

export type CertificateKind = "ca" | "server" | "device";

const OID = {
  ed25519: "1.3.101.112",
  commonName: "2.5.4.3",
  basicConstraints: "2.5.29.19",
  keyUsage: "2.5.29.15",
  extKeyUsage: "2.5.29.37",
  subjectKeyIdentifier: "2.5.29.14",
  authorityKeyIdentifier: "2.5.29.35",
  serverAuth: "1.3.6.1.5.5.7.3.1",
  clientAuth: "1.3.6.1.5.5.7.3.2",
} as const;

/** Certificates start a few minutes back, so a slightly slow clock on the other side still accepts them (R22). */
export const CLOCK_SKEW_MS = 5 * 60_000;

export interface CertificateSpec {
  kind: CertificateKind;
  /** The subject's common name: the device id, or a fixed name for the CA and the listener. */
  subject: string;
  publicKey: KeyObject;
  /** The issuer; omitted for a self-signed certificate (the CA and the listener). */
  issuer?: { name: string; privateKey: KeyObject; publicKey: KeyObject };
  /** Self-signed certificates sign with this key. */
  privateKey?: KeyObject;
  notBefore: Date;
  notAfter: Date;
}

export interface KeyPair {
  publicKey: KeyObject;
  privateKey: KeyObject;
}

export function generateKeyPair(): KeyPair {
  return generateKeyPairSync("ed25519");
}

export function spkiDer(publicKey: KeyObject): Buffer {
  return publicKey.export({ type: "spki", format: "der" });
}

/** The key pin runners keep for the listener: SHA-256 of the SubjectPublicKeyInfo, base64url. */
export function keyPin(publicKey: KeyObject): string {
  return createHash("sha256").update(spkiDer(publicKey)).digest("base64url");
}

/** The fingerprint the device list keys on: SHA-256 of the whole certificate, lowercase hex. */
export function certificateFingerprint(certificate: X509Certificate | string): string {
  const x509 = typeof certificate === "string" ? new X509Certificate(certificate) : certificate;
  return createHash("sha256").update(x509.raw).digest("hex");
}

/** RFC 5280 §4.2.1.2 method 1: SHA-1 of the key's bits (for Ed25519 the last 32 bytes of the SPKI). */
function keyIdentifier(publicKey: KeyObject): Buffer {
  return createHash("sha1").update(spkiDer(publicKey).subarray(-32)).digest();
}

const name = (commonName: string) => sequence(set(sequence(objectIdentifier(OID.commonName), utf8String(commonName))));
const algorithm = sequence(objectIdentifier(OID.ed25519));

function extension(oid: string, critical: boolean, value: Buffer): Buffer {
  return sequence(objectIdentifier(oid), ...(critical ? [boolean(true)] : []), octetString(value));
}

function extensions(spec: CertificateSpec): Buffer {
  const issuerKey = spec.issuer?.publicKey ?? spec.publicKey;
  const list = [
    // CA: may sign end-entity certificates only (path length 0).
    extension(OID.basicConstraints, true, spec.kind === "ca" ? sequence(boolean(true), smallInteger(0)) : sequence()),
    // CA: keyCertSign; others: digitalSignature (TLS 1.3 CertificateVerify).
    extension(OID.keyUsage, true, spec.kind === "ca" ? bitString(Buffer.from([0x04]), 2) : bitString(Buffer.from([0x80]), 7)),
    extension(OID.subjectKeyIdentifier, false, octetString(keyIdentifier(spec.publicKey))),
    extension(OID.authorityKeyIdentifier, false, sequence(implicitBytes(0, keyIdentifier(issuerKey)))),
  ];
  if (spec.kind !== "ca") {
    list.push(extension(OID.extKeyUsage, false, sequence(objectIdentifier(spec.kind === "server" ? OID.serverAuth : OID.clientAuth))));
  }
  return explicit(3, sequence(...list));
}

/** A new certificate as PEM. */
export function createCertificate(spec: CertificateSpec): string {
  const signer = spec.issuer?.privateKey ?? spec.privateKey;
  if (!signer) throw new Error("A self-signed certificate needs its private key.");
  if (spec.notAfter <= spec.notBefore) throw new Error("A certificate must end after it starts.");
  // 16 random bytes with the top bit cleared: a positive serial of at most 20 octets (RFC 5280 §4.1.2.2).
  const serial = randomBytes(16);
  serial[0] = (serial[0] ?? 0) & 0x7f;
  const tbs = sequence(
    explicit(0, smallInteger(2)),
    unsignedInteger(serial),
    algorithm,
    name(spec.issuer?.name ?? spec.subject),
    sequence(time(spec.notBefore), time(spec.notAfter)),
    name(spec.subject),
    spkiDer(spec.publicKey),
    extensions(spec),
  );
  const der = sequence(tbs, algorithm, bitString(sign(null, tbs, signer)));
  const lines = der.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}

/** The public key of a certificate, as the TLS stack sees it. */
export function certificateKey(certificate: string): KeyObject {
  return createPublicKey(new X509Certificate(certificate).publicKey.export({ type: "spki", format: "pem" }));
}

/** The common name of a certificate's subject, or undefined. */
export function commonName(certificate: X509Certificate): string | undefined {
  return /^CN=(.+)$/m.exec(certificate.subject)?.[1];
}

/** When a certificate is due for renewal: after two thirds of its life (PLAN §8 E45). */
export function renewalDue(certificate: X509Certificate, now: Date = new Date()): boolean {
  const from = Date.parse(certificate.validFrom);
  const to = Date.parse(certificate.validTo);
  return now.getTime() >= from + ((to - from) * 2) / 3;
}
