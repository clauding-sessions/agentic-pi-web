// Web Push without a package: the message encryption of RFC 8291 (aes128gcm,
// RFC 8188) and the VAPID authorization of RFC 8292, both on node:crypto.
// Pi Web used `web-push`; the two RFCs need a few dozen lines, and the tests
// check them against RFC 8291's own example.
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from "node:crypto";

export interface VapidKeys {
  /** The uncompressed P-256 point (65 bytes), base64url: the browser's `applicationServerKey`. */
  publicKey: string;
  /** The private scalar (32 bytes), base64url. Never leaves the server. */
  privateKey: string;
}

/** A browser's subscription keys, as `PushSubscription.toJSON()` gives them. */
export interface SubscriptionKeys {
  p256dh: string;
  auth: string;
}

/** One record of 4096 bytes: what every push service accepts (RFC 8291 §4). */
const RECORD_SIZE = 4096;
const HEADER_BYTES = 16 + 4 + 1 + 65;
const TAG_BYTES = 16;
/** The longest plaintext that fits one record (one byte goes to the padding delimiter). */
export const MAX_PLAINTEXT_BYTES = RECORD_SIZE - HEADER_BYTES - TAG_BYTES - 1;

export const toBase64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

/** Strict base64url (no padding, no other characters), decoded; undefined otherwise. */
export function fromBase64Url(text: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return undefined;
  const bytes = Buffer.from(text, "base64url");
  return bytes.toString("base64url") === text ? bytes : undefined;
}

export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: toBase64Url(ecdh.getPublicKey()), privateKey: toBase64Url(padTo32(ecdh.getPrivateKey())) };
}

/** Whether a stored key pair is usable: the private key yields the public one. */
export function isVapidKeyPair(keys: VapidKeys): boolean {
  const privateKey = fromBase64Url(keys.privateKey);
  if (privateKey?.length !== 32) return false;
  try {
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(privateKey);
    return toBase64Url(ecdh.getPublicKey()) === keys.publicKey;
  } catch {
    return false;
  }
}

/** Whether the browser's keys are a P-256 point and a 16-byte secret (RFC 8291 §3). */
export function isSubscriptionKeys(keys: SubscriptionKeys): boolean {
  const point = fromBase64Url(keys.p256dh);
  const auth = fromBase64Url(keys.auth);
  if (point?.length !== 65 || point[0] !== 4 || auth?.length !== 16) return false;
  try {
    // computeSecret refuses a point that is not on the curve.
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    ecdh.computeSecret(point);
    return true;
  } catch {
    return false;
  }
}

const hmac = (key: Uint8Array, ...data: Uint8Array[]): Buffer => {
  const mac = createHmac("sha256", key);
  for (const part of data) mac.update(part);
  return mac.digest();
};

/** HKDF (RFC 5869) with one block of output, which is all RFC 8291 needs. */
const hkdf = (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Buffer =>
  hmac(hmac(salt, ikm), info, Buffer.from([1])).subarray(0, length);

export interface EncryptOptions {
  /** Tests fix the salt and the server's one-time key; otherwise both are random. */
  salt?: Uint8Array;
  localPrivateKey?: Uint8Array;
}

/** The body of a push message (RFC 8291 §4): header, then one encrypted record. */
export function encryptPayload(plaintext: Uint8Array, keys: SubscriptionKeys, options: EncryptOptions = {}): Buffer {
  if (plaintext.length > MAX_PLAINTEXT_BYTES) throw new RangeError("The push message is too long.");
  const uaPublic = fromBase64Url(keys.p256dh);
  const authSecret = fromBase64Url(keys.auth);
  if (!uaPublic || !authSecret) throw new TypeError("Invalid subscription keys.");
  const ecdh = createECDH("prime256v1");
  if (options.localPrivateKey) ecdh.setPrivateKey(options.localPrivateKey);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const salt = options.salt ?? randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // 0x02: the last (and only) record, without further padding.
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(HEADER_BYTES);
  Buffer.from(salt).copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);
  return Buffer.concat([header, ciphertext]);
}

/** `Authorization` for a push service (RFC 8292 §3): a JWT for the endpoint's origin, signed ES256. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, nowMs = Date.now()): string {
  const publicKey = fromBase64Url(keys.publicKey);
  const privateKey = fromBase64Url(keys.privateKey);
  if (publicKey?.length !== 65 || privateKey?.length !== 32) throw new TypeError("Invalid VAPID keys.");
  const key = createPrivateKey({
    format: "jwk",
    key: { kty: "EC", crv: "P-256", d: toBase64Url(privateKey), x: toBase64Url(publicKey.subarray(1, 33)), y: toBase64Url(publicKey.subarray(33)) },
  });
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  // 12 hours: well inside the 24 hours a push service accepts.
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: subject };
  const unsigned = `${encode({ typ: "JWT", alg: "ES256" })}.${encode(claims)}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${keys.publicKey}`;
}

function padTo32(bytes: Buffer): Buffer {
  return bytes.length >= 32 ? bytes : Buffer.concat([Buffer.alloc(32 - bytes.length), bytes]);
}
