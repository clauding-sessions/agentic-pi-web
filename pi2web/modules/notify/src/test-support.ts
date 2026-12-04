// For tests: a browser's side of web push. It subscribes with its own key and
// decrypts what a push service would hand it (RFC 8291 §3.4).
import { createDecipheriv, createECDH, createHmac } from "node:crypto";

export interface TestBrowser {
  keys: { p256dh: string; auth: string };
  decrypt(body: Uint8Array): Buffer;
}

export function testBrowser(): TestBrowser {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = Buffer.from(Array.from({ length: 16 }, (_, i) => i + 1));
  return {
    keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: auth.toString("base64url") },
    decrypt: (body) => decryptPush(Buffer.from(body), ua.getPrivateKey(), auth),
  };
}

export function decryptPush(body: Buffer, uaPrivate: Buffer, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  if (body.readUInt32BE(16) !== 4096) throw new Error("unexpected record size");
  const idLength = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idLength);
  const ua = createECDH("prime256v1");
  ua.setPrivateKey(uaPrivate);
  const secret = ua.computeSecret(asPublic);
  const mac = (key: Buffer, ...parts: Buffer[]) => parts.reduce((h, p) => h.update(p), createHmac("sha256", key)).digest();
  const expand = (s: Buffer, ikm: Buffer, info: Buffer, n: number) => mac(mac(s, ikm), info, Buffer.from([1])).subarray(0, n);
  const ikm = expand(authSecret, secret, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32);
  const cek = expand(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = expand(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const record = body.subarray(21 + idLength);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
  if (padded.at(-1) !== 2) throw new Error("not the last record");
  return padded.subarray(0, -1);
}
