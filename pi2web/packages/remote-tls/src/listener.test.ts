// T12.2 acceptance: a runner that was not invited, whose certificate expired
// or that was revoked does not get past the TLS handshake. "Past" means: the
// orchestrator never hands the connection to the protocol and never sends a
// byte. For an expired or foreign certificate OpenSSL refuses in the
// handshake itself; a revoked device's certificate is still valid to OpenSSL,
// so the device list closes the connection before anything is read or written.
import assert from "node:assert/strict";
import { connect } from "node:tls";
import { after, before, test } from "node:test";
import { createCertificate, generateKeyPair } from "./certificates.ts";
import { CA_NAME } from "./orchestrator-pki.ts";
import { connectPinned } from "./runner-connect.ts";
import { Fixture, outcome } from "./fixture.test-support.ts";

const fixture = new Fixture();
before(() => fixture.start());
after(() => fixture.close());

const pem = (key: ReturnType<typeof generateKeyPair>["privateKey"]) => key.export({ type: "pkcs8", format: "pem" }) as string;
const DAY = 24 * 60 * 60_000;

/** Connects with this key and certificate (or none) and reports what the client saw. */
async function attempt(credentials: { key?: string; cert?: string; maxVersion?: "TLSv1.2" }): Promise<{ seen: string; accepted: boolean }> {
  const address = fixture.remote.address!;
  const before = fixture.accepted.length;
  const socket = connect({
    host: address.host,
    port: address.port,
    rejectUnauthorized: false,
    ...(credentials.maxVersion ? { maxVersion: credentials.maxVersion } : {}),
    ...(credentials.key && credentials.cert ? { key: credentials.key, cert: credentials.cert } : {}),
  });
  const seen = await outcome(socket);
  return { seen, accepted: fixture.accepted.length > before };
}

function lastRefusal(): Record<string, unknown> | undefined {
  return fixture.remote.audit.read(20).find((entry) => entry.event === "connection.refused");
}

/** A device certificate from the orchestrator's own CA, as if it had been issued at `issuedAt`. */
function caSigned(deviceId: string, notBefore: Date, notAfter: Date) {
  const keys = generateKeyPair();
  const ca = (fixture.remote.pki as unknown as { ca: { keys: ReturnType<typeof generateKeyPair> } }).ca.keys;
  const cert = createCertificate({ kind: "device", subject: deviceId, publicKey: keys.publicKey, issuer: { name: CA_NAME, ...ca }, notBefore, notAfter });
  return { key: pem(keys.privateKey), cert };
}

test("a paired runner gets through, and both ends showed the same verification code", async () => {
  const { runner, deviceId, codes } = await fixture.pairedRunner();
  assert.match(codes.runner, /^\d{4} \d{4}$/);
  assert.equal(codes.runner, codes.orchestrator);
  const { socket } = await runner.connect();
  assert.equal(await outcome(socket, 300), "hello");
  assert.equal(fixture.accepted.at(-1)?.device.id, deviceId);
});

test("no client certificate: refused in the handshake", async () => {
  assert.deepEqual(await attempt({}), { seen: "", accepted: false });
  assert.equal(lastRefusal()?.reason, "handshake");
});

test("a certificate from another CA (not invited): refused in the handshake", async () => {
  const ca = generateKeyPair();
  const device = generateKeyPair();
  const now = Date.now();
  const cert = createCertificate({
    kind: "device",
    subject: "d-intruder0000",
    publicKey: device.publicKey,
    issuer: { name: CA_NAME, ...ca },
    notBefore: new Date(now - DAY),
    notAfter: new Date(now + DAY),
  });
  assert.deepEqual(await attempt({ key: pem(device.privateKey), cert }), { seen: "", accepted: false });
});

test("a self-signed certificate that copies the CA's name: refused", async () => {
  const keys = generateKeyPair();
  const now = Date.now();
  const cert = createCertificate({ kind: "device", subject: CA_NAME, ...keys, notBefore: new Date(now - DAY), notAfter: new Date(now + DAY) });
  assert.deepEqual(await attempt({ key: pem(keys.privateKey), cert }), { seen: "", accepted: false });
});

test("an expired certificate of a paired device: refused in the handshake", async () => {
  const { deviceId } = await fixture.pairedRunner("Old box");
  const now = Date.now();
  const expired = caSigned(deviceId, new Date(now - 40 * DAY), new Date(now - 10 * DAY));
  assert.deepEqual(await attempt(expired), { seen: "", accepted: false });
  assert.equal(lastRefusal()?.reason, "handshake");
});

test("a certificate the CA signed but the device list does not know: closed before any byte", async () => {
  const now = Date.now();
  const unknown = caSigned("d-notinthelist", new Date(now - DAY), new Date(now + DAY));
  assert.deepEqual(await attempt(unknown), { seen: "", accepted: false });
  assert.equal(lastRefusal()?.reason, "unknown");
});

test("a revoked device: closed before any byte, and its open connections close at once", async () => {
  const { runner, deviceId } = await fixture.pairedRunner("Revoked box");
  const open = await runner.connect();
  const openOutcome = outcome(open.socket, 3_000);
  await fixture.waitFor(() => fixture.remote.listener.connectionCount(deviceId) === 1 || undefined);
  assert.equal(fixture.remote.revokeDevice(deviceId), true);
  assert.equal(await openOutcome, "hello");
  assert.equal(open.socket.destroyed, true);

  const before = fixture.accepted.length;
  const again = await runner.connect();
  assert.equal(await outcome(again.socket), "");
  assert.equal(fixture.accepted.length, before);
  assert.deepEqual({ reason: lastRefusal()?.reason, deviceId: lastRefusal()?.deviceId }, { reason: "revoked", deviceId });
});

test("the listener's own certificate used as a client certificate: refused", async () => {
  const { key, cert } = fixture.remote.pki.tlsCredentials();
  assert.deepEqual(await attempt({ key, cert }), { seen: "", accepted: false });
});

test("TLS 1.2: refused even with a valid device certificate", async () => {
  const { runner } = await fixture.pairedRunner("Legacy box");
  const credentials = (runner as unknown as { credentials(): { key: string; cert: string } }).credentials();
  assert.deepEqual(await attempt({ ...credentials, maxVersion: "TLSv1.2" }), { seen: "", accepted: false });
});

test("a runner refuses a listener whose key does not match its pin, before it sends anything", async () => {
  const address = fixture.remote.address!;
  const other = "A".repeat(43);
  await assert.rejects(connectPinned({ address, pins: [other] }), { name: "PinMismatchError" });
});
