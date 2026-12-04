// The parts on their own: certificates, listen addresses, the audit log, key files.
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkListenAddress } from "./addresses.ts";
import { AuditLog } from "./audit.ts";
import { commonName, createCertificate, generateKeyPair, renewalDue } from "./certificates.ts";
import { DeviceStore } from "./device-store.ts";
import { time } from "./der.ts";
import { decodeInvitation, encodeInvitation } from "./invitation.ts";
import { CA_NAME, OrchestratorPki } from "./orchestrator-pki.ts";
import { verificationCode, verifyProof, encodePublicKey, signProof } from "./pairing-crypto.ts";
import { InsecureFileError, readPrivateFile } from "./private-files.ts";

const temp = () => mkdtempSync(join(tmpdir(), "p2w-remote-unit-"));

test("certificates: a CA that signs only end entities, server and device certificates told apart by EKU", () => {
  const dir = temp();
  try {
    const pki = new OrchestratorPki(dir);
    const ca = new X509Certificate(pki.caCertificate);
    assert.equal(ca.ca, true);
    assert.equal(ca.checkIssued(ca), true);
    const device = new X509Certificate(pki.issueDeviceCertificate("d-abcdefghijkl", generateKeyPair().publicKey).certificate);
    assert.equal(device.ca, false);
    assert.equal(device.checkIssued(ca), true);
    assert.equal(device.verify(ca.publicKey), true);
    assert.deepEqual(device.keyUsage, ["1.3.6.1.5.5.7.3.2"]);
    assert.equal(commonName(device), "d-abcdefghijkl");
    const days = (Date.parse(device.validTo) - Date.parse(device.validFrom)) / 86_400_000;
    assert.ok(days > 30 && days < 30.01, String(days));
    const server = new X509Certificate(pki.tlsCredentials().cert);
    assert.deepEqual(server.keyUsage, ["1.3.6.1.5.5.7.3.1"]);
    assert.equal(server.checkIssued(ca), false);
    // The same keys after a restart: runners keep their pins.
    assert.deepEqual(new OrchestratorPki(dir).listenerPins(), pki.listenerPins());
    for (const file of ["ca.key", "listener.key"]) assert.equal(statSync(join(dir, file)).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("certificates: times past 2049 use GeneralizedTime; renewal is due after two thirds", () => {
  assert.equal(time(new Date("2049-12-31T23:59:59Z")).toString("latin1", 2), "491231235959Z");
  assert.equal(time(new Date("2050-01-01T00:00:00Z")).toString("latin1", 2), "20500101000000Z");
  const keys = generateKeyPair();
  const cert = new X509Certificate(createCertificate({ kind: "device", subject: "d", ...keys, notBefore: new Date("2026-01-01T00:00:00Z"), notAfter: new Date("2026-01-31T00:00:00Z") }));
  assert.equal(renewalDue(cert, new Date("2026-01-20T23:00:00Z")), false);
  assert.equal(renewalDue(cert, new Date("2026-01-21T00:00:01Z")), true);
  assert.throws(() => createCertificate({ kind: "ca", subject: CA_NAME, publicKey: keys.publicKey, notBefore: new Date(), notAfter: new Date(Date.now() + 1000) }), /private key/);
});

test("proofs and verification codes", () => {
  const keys = generateKeyPair();
  const exporter = Buffer.alloc(32, 7);
  const proof = signProof(keys.privateKey, exporter, "pair");
  const publicKey = encodePublicKey(keys.publicKey);
  assert.ok(verifyProof(publicKey, proof, exporter, "pair"));
  assert.equal(verifyProof(publicKey, proof, exporter, "renew"), undefined);
  assert.equal(verifyProof(publicKey, proof, Buffer.alloc(32, 8), "pair"), undefined);
  assert.equal(verifyProof("AAAA", proof, exporter, "pair"), undefined);
  const listener = generateKeyPair().publicKey;
  const code = verificationCode(listener, keys.publicKey, exporter);
  assert.match(code, /^\d{4} \d{4}$/);
  assert.notEqual(verificationCode(listener, keys.publicKey, Buffer.alloc(32, 8)), code);
});

test("listen addresses: LAN, WireGuard/Tailscale and loopback only", () => {
  for (const host of ["192.168.1.10", "10.0.0.2", "172.16.5.1", "172.31.255.1", "100.64.0.1", "100.127.1.1", "127.0.0.1", "::1", "fd12:3456::1", "fc00::5", "::ffff:192.168.1.2"]) {
    assert.deepEqual(checkListenAddress(host), { ok: true }, host);
  }
  for (const host of ["0.0.0.0", "::", "8.8.8.8", "172.32.0.1", "100.128.0.1", "169.254.1.1", "2001:db8::1", "fe80::1", "localhost", "box.lan", "::ffff:8.8.8.8"]) {
    assert.equal(checkListenAddress(host).ok, false, host);
  }
});

test("invitations: damaged, foreign or expired text is refused with a clear message", () => {
  const good = { v: 1 as const, addresses: [{ host: "192.168.1.2", port: 31418 }], pin: "p".repeat(43), code: "c".repeat(22), expiresAt: new Date(Date.now() + 60_000).toISOString() };
  assert.deepEqual(decodeInvitation(`  ${encodeInvitation(good)}\n`), good);
  assert.throws(() => decodeInvitation("https://example.com"), /not a Pi2Web invitation/);
  assert.throws(() => decodeInvitation("p2w-invite:@@@"), /damaged/);
  assert.throws(() => decodeInvitation(encodeInvitation({ ...good, addresses: [{ host: "evil.example", port: 1 }] })), /damaged/);
  assert.throws(() => decodeInvitation(encodeInvitation(good), new Date(Date.now() + 120_000)), /expired/);
});

test("audit log: JSON lines in a 0600 file, newest first, rotated at its size", () => {
  const dir = temp();
  try {
    const audit = new AuditLog(join(dir, "audit.jsonl"), { maxBytes: 300 });
    for (let i = 0; i < 10; i++) audit.record("pairing.refused", { reason: "code", n: i });
    assert.equal(statSync(join(dir, "audit.jsonl")).mode & 0o777, 0o600);
    // Each line is about 80 bytes: the current file holds the newest, `.1` the size before it.
    const entries = audit.read(100);
    assert.deepEqual(entries.slice(0, 3).map((entry) => entry.n), [9, 8, 7]);
    assert.ok(entries.length >= 3 && entries.length < 10, String(entries.length));
    assert.equal(entries[0]?.event, "pairing.refused");
    assert.ok(statSync(join(dir, "audit.jsonl")).size <= 300);
    assert.ok(readFileSync(join(dir, "audit.jsonl.1"), "utf8").length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("device list: revoked and superseded certificates are refused, and the file must be private", () => {
  const dir = temp();
  let now = new Date("2026-12-01T00:00:00Z");
  try {
    const devices = new DeviceStore(dir, { now: () => now });
    const [a, b, c] = ["a", "b", "c"].map((ch) => ch.repeat(64));
    devices.add({ id: "d-aaaaaaaaaaaa", name: "One", fingerprint: a!, notAfter: "2026-12-31T00:00:00.000Z" });
    assert.equal(devices.authorize(a!).ok, true);
    devices.addCertificate("d-aaaaaaaaaaaa", b!, "2027-01-20T00:00:00.000Z");
    devices.addCertificate("d-aaaaaaaaaaaa", c!, "2027-02-10T00:00:00.000Z");
    // Only the newest unexpired one before the current stays.
    assert.deepEqual(devices.authorize(a!), { ok: false, reason: "unknown" });
    assert.equal(devices.authorize(b!).ok, true);
    now = new Date("2027-01-25T00:00:00Z");
    assert.deepEqual(devices.authorize(b!), { ok: false, reason: "expired", deviceId: "d-aaaaaaaaaaaa" });
    devices.revoke("d-aaaaaaaaaaaa");
    assert.deepEqual(devices.authorize(c!), { ok: false, reason: "revoked", deviceId: "d-aaaaaaaaaaaa" });
    assert.equal(new DeviceStore(dir).get("d-aaaaaaaaaaaa")?.state, "revoked");
    chmodSync(join(dir, "devices.json"), 0o644);
    assert.throws(() => new DeviceStore(dir), InsecureFileError);
    writeFileSync(join(dir, "other"), "x", { mode: 0o644 });
    assert.throws(() => readPrivateFile(join(dir, "other")), /accessible by other users/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
