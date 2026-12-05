import assert from "node:assert/strict";
import { createECDH, createPublicKey, verify } from "node:crypto";
import { test } from "node:test";
import { decryptPush as decrypt } from "../test-support.ts";
import {
  MAX_PLAINTEXT_BYTES,
  encryptPayload,
  fromBase64Url,
  generateVapidKeys,
  isSubscriptionKeys,
  isVapidKeyPair,
  toBase64Url,
  vapidAuthorization,
} from "./web-push.ts";

// RFC 8291, Appendix A.
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  authSecret: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

const bytes = (text: string) => {
  const decoded = fromBase64Url(text);
  assert.ok(decoded, text);
  return decoded;
};

test("the message body is RFC 8291's example, byte for byte", () => {
  const body = encryptPayload(Buffer.from(RFC.plaintext), { p256dh: RFC.uaPublic, auth: RFC.authSecret }, {
    salt: bytes(RFC.salt),
    localPrivateKey: bytes(RFC.asPrivate),
  });
  assert.equal(toBase64Url(body), RFC.body);
});

test("a random key and salt each time; the browser decrypts it", () => {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = Buffer.alloc(16, 7);
  const keys = { p256dh: toBase64Url(ua.getPublicKey()), auth: toBase64Url(auth) };
  const message = Buffer.from(JSON.stringify({ title: "Done", body: "Täsk finished. 任务" }));
  const first = encryptPayload(message, keys);
  const second = encryptPayload(message, keys);
  assert.notDeepEqual(first.subarray(0, 86), second.subarray(0, 86));
  assert.deepEqual(decrypt(first, ua.getPrivateKey(), auth), message);
  assert.deepEqual(decrypt(second, ua.getPrivateKey(), auth), message);
  assert.deepEqual(decrypt(encryptPayload(Buffer.from(RFC.plaintext), { p256dh: RFC.uaPublic, auth: RFC.authSecret }), bytes(RFC.uaPrivate), bytes(RFC.authSecret)), Buffer.from(RFC.plaintext));
});

test("a message longer than one record is refused, the longest that fits is not", () => {
  const keys = { p256dh: RFC.uaPublic, auth: RFC.authSecret };
  assert.equal(encryptPayload(Buffer.alloc(MAX_PLAINTEXT_BYTES), keys).length, 4096);
  assert.throws(() => encryptPayload(Buffer.alloc(MAX_PLAINTEXT_BYTES + 1), keys), RangeError);
});

test("subscription keys: a point on P-256 and a 16-byte secret, strict base64url", () => {
  assert.equal(isSubscriptionKeys({ p256dh: RFC.uaPublic, auth: RFC.authSecret }), true);
  assert.equal(isSubscriptionKeys({ p256dh: `${RFC.uaPublic}=`, auth: RFC.authSecret }), false);
  assert.equal(isSubscriptionKeys({ p256dh: RFC.uaPublic, auth: "BTBZMqHH6r4Tts7J_aSI" }), false);
  // 65 bytes with the right prefix, but not on the curve.
  assert.equal(isSubscriptionKeys({ p256dh: toBase64Url(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)])), auth: RFC.authSecret }), false);
  // Compressed points are not what browsers send.
  assert.equal(isSubscriptionKeys({ p256dh: toBase64Url(Buffer.concat([Buffer.from([2]), Buffer.alloc(32, 1)])), auth: RFC.authSecret }), false);
  assert.equal(isSubscriptionKeys({ p256dh: "", auth: "" }), false);
});

test("VAPID: generated keys pair up, the JWT verifies with the public key and names the endpoint's origin", () => {
  const keys = generateVapidKeys();
  assert.equal(bytes(keys.publicKey).length, 65);
  assert.equal(bytes(keys.privateKey).length, 32);
  assert.equal(isVapidKeyPair(keys), true);
  assert.equal(isVapidKeyPair({ ...keys, publicKey: generateVapidKeys().publicKey }), false);
  assert.equal(isVapidKeyPair({ publicKey: keys.publicKey, privateKey: "short" }), false);

  const now = Date.UTC(2026, 11, 4, 12);
  const header = vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc?x=1", keys, "https://www.npmjs.com/package/pi2web", now);
  const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
  assert.ok(match);
  const [, head, claims, signature, k] = match as unknown as [string, string, string, string, string];
  assert.equal(k, keys.publicKey);
  assert.deepEqual(JSON.parse(Buffer.from(head, "base64url").toString()), { typ: "JWT", alg: "ES256" });
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), {
    aud: "https://fcm.googleapis.com",
    exp: now / 1000 + 12 * 3600,
    sub: "https://www.npmjs.com/package/pi2web",
  });
  const point = bytes(keys.publicKey);
  const publicKey = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: toBase64Url(point.subarray(1, 33)), y: toBase64Url(point.subarray(33)) } });
  assert.equal(verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, bytes(signature)), true);
});
