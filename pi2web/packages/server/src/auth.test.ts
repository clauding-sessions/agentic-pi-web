import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { AuthThrottle, Authenticator, SESSION_MAX_AGE_S } from "./auth.ts";

const key = randomBytes(32);
const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;

test("checks the credential", () => {
  const auth = new Authenticator("s3cret", key);
  assert.ok(auth.checkCredential("s3cret"));
  assert.ok(!auth.checkCredential("s3cre"));
  assert.ok(!auth.checkCredential(""));
});

test("Basic auth needs user pi and the credential", () => {
  const auth = new Authenticator("s3cret", key);
  assert.ok(auth.checkBasic(basic("pi", "s3cret")));
  assert.ok(auth.checkBasic(basic("pi", "s3cret").replace("Basic", "basic")));
  assert.ok(!auth.checkBasic(basic("root", "s3cret")));
  assert.ok(!auth.checkBasic(basic("pi", "wrong")));
  assert.ok(!auth.checkBasic("Basic !!!"));
  assert.ok(!auth.checkBasic(`Basic ${Buffer.from("no-colon").toString("base64")}`));
  assert.ok(!auth.checkBasic(`Basic ${Buffer.from([0x70, 0x69, 0x3a, 0xff]).toString("base64")}`));
  assert.ok(!auth.checkBasic(undefined));
});

test("a UTF-8 password with colons passes as typed (Pi Web's web-auth.test)", () => {
  const password = "pässwörd:with:colons";
  const auth = new Authenticator(password, key);
  assert.ok(auth.checkBasic(basic("pi", password)));
  assert.ok(!auth.checkBasic(basic("pi", "pässwörd")));
});

test("session cookies verify, expire and are bound to key and credential", () => {
  const auth = new Authenticator("s3cret", key);
  const now = Date.now();
  const token = auth.issueSession(now);
  assert.ok(auth.verifySession(token, now));
  assert.ok(!auth.verifySession(token, now + (SESSION_MAX_AGE_S + 1) * 1000));
  // A changed last character: never the one it already is.
  const tampered = `${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`;
  assert.ok(!auth.verifySession(tampered, now));
  assert.ok(!new Authenticator("changed", key).verifySession(token, now));
  assert.ok(!new Authenticator("s3cret", randomBytes(32)).verifySession(token, now));
  assert.ok(!auth.verifySession("v1.99999999999.abc.def", now));
});

test("disabled authentication accepts nothing", () => {
  const auth = new Authenticator(undefined, key);
  assert.equal(auth.enabled, false);
  assert.ok(!auth.checkCredential(""));
  assert.ok(!auth.checkBasic(basic("pi", "")));
  assert.ok(!auth.verifySession(auth.issueSession()));
});

test("throttle backs off exponentially, caps, and resets after quiet time", () => {
  const throttle = new AuthThrottle();
  const t0 = 1_000_000;
  assert.equal(throttle.retryAfterMs(t0), 0);
  assert.equal(throttle.recordFailure(t0), 1_000);
  assert.equal(throttle.recordFailure(t0), 2_000);
  assert.equal(throttle.retryAfterMs(t0 + 500), 1_500);
  for (let i = 0; i < 10; i++) throttle.recordFailure(t0);
  assert.equal(throttle.retryAfterMs(t0), 60_000);
  assert.equal(throttle.recordFailure(t0 + AuthThrottle.RESET_AFTER_MS), 1_000);
  throttle.recordSuccess();
  assert.equal(throttle.retryAfterMs(t0 + AuthThrottle.RESET_AFTER_MS), 0);
  assert.equal(throttle.recordFailure(t0 + AuthThrottle.RESET_AFTER_MS), 1_000);
});
