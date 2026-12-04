// Pairing (threat model §5.3): one-time codes, expiry, single use, the
// verification code, the pin, proof of the device key, exactly one
// orchestrator per runner; then renewal and a change of the listener key.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { LIMITS, PROTOCOL_VERSION } from "@pi2web/remote-protocol";
import { generateKeyPair, keyPin } from "./certificates.ts";
import { Fixture, outcome } from "./fixture.test-support.ts";
import { FramedSocket } from "./framed.ts";
import { decodeInvitation, encodeInvitation } from "./invitation.ts";
import { MAX_WRONG_CODES } from "./invitations.ts";
import { encodePublicKey, exporterValue, signProof } from "./pairing-crypto.ts";
import { connectPinned } from "./runner-connect.ts";
import { pairRunner, type PairingError } from "./runner-pair.ts";

const fixture = new Fixture();
before(() => fixture.start());
after(() => fixture.close());

const pairOptions = (invitation: string) => ({ invitation, name: "Box", software: "0.1.0", onVerification: () => undefined });

/** Sends one raw pairing request and returns the orchestrator's first reply. */
async function rawPair(invitationText: string, change: (request: Record<string, unknown>, exporter: Buffer) => Record<string, unknown>) {
  const invitation = decodeInvitation(invitationText);
  const { socket } = await connectPinned({ address: invitation.addresses[0]!, pins: [invitation.pin] });
  const framed = new FramedSocket(socket, LIMITS.handshakeFrameBytes);
  const keys = generateKeyPair();
  const exporter = exporterValue(socket);
  const request = { type: "pair", protocol: PROTOCOL_VERSION, software: "0.1.0", code: invitation.code, name: "Raw", publicKey: encodePublicKey(keys.publicKey), proof: signProof(keys.privateKey, exporter, "pair") };
  framed.send(change(request, exporter));
  const reply = await framed.next(5_000);
  socket.destroy();
  return reply === null ? null : (JSON.parse(reply) as Record<string, unknown>);
}

const stateOf = (id: string) => fixture.remote.invitations.list().find((entry) => entry.id === id)?.state;

test("the pairing listener runs only while an invitation is open", async () => {
  assert.equal(fixture.remote.pairingListening, false);
  const invitation = await fixture.remote.createInvitation();
  assert.equal(fixture.remote.pairingListening, true);
  fixture.remote.revokeInvitation(invitation.id);
  await fixture.waitFor(() => !fixture.remote.pairingListening || undefined);
  await assert.rejects(pairRunner(fixture.runner(), pairOptions(invitation.text)), (error: PairingError) => error.reason === "unreachable");
});

test("the invitation holds the pin, the code and an expiry of at most 10 minutes; the orchestrator keeps no code", async () => {
  const created = await fixture.remote.createInvitation(60 * 60_000);
  const invitation = decodeInvitation(created.text);
  assert.equal(invitation.pin, keyPin(fixture.remote.pki.listenerPublicKey));
  assert.match(invitation.code, /^[\w-]{22}$/);
  assert.ok(Date.parse(invitation.expiresAt) - Date.now() <= 10 * 60_000);
  assert.ok(!JSON.stringify(fixture.remote.invitations.list()).includes(invitation.code));
  assert.ok(!JSON.stringify(fixture.remote.audit.read()).includes(invitation.code));
  fixture.remote.revokeInvitation(created.id);
});

test("a wrong code is refused, and five wrong codes void the open invitation", async () => {
  const created = await fixture.remote.createInvitation();
  const invitation = decodeInvitation(created.text);
  const wrong = encodeInvitation({ ...invitation, code: "x".repeat(22) });
  for (let i = 0; i < MAX_WRONG_CODES; i++) {
    await assert.rejects(pairRunner(fixture.runner(), pairOptions(wrong)), (error: PairingError) => error.reason === "code");
  }
  assert.equal(stateOf(created.id), "void");
  await fixture.waitFor(() => !fixture.remote.pairingListening || undefined);
});

test("an invitation is single use", async () => {
  const created = await fixture.remote.createInvitation();
  const first = pairRunner(fixture.runner(), pairOptions(created.text));
  await fixture.waitFor(() => stateOf(created.id) === "claimed" || undefined);
  // The listener stays up for the waiting pairing only if another invitation is open.
  const other = await fixture.remote.createInvitation();
  const second = await rawPair(encodeInvitation({ ...decodeInvitation(other.text), code: decodeInvitation(created.text).code }), (request) => request);
  assert.equal(second?.reason, "code");
  fixture.remote.revokeInvitation(other.id);
  assert.equal(fixture.remote.confirmPairing(created.id).ok, true);
  await first;
});

test("a rejected pairing leaves the runner unpaired and issues nothing", async () => {
  const devices = fixture.remote.devices.list().length;
  const created = await fixture.remote.createInvitation();
  const runner = fixture.runner();
  const paired = pairRunner(runner, pairOptions(created.text));
  await fixture.waitFor(() => stateOf(created.id) === "claimed" || undefined);
  assert.equal(fixture.remote.rejectPairing(created.id), true);
  await assert.rejects(paired, (error: PairingError) => error.reason === "rejected");
  assert.equal(runner.pairing, undefined);
  assert.equal(fixture.remote.devices.list().length, devices);
});

test("an invitation that expires while waiting for the admin: the runner is told so", async () => {
  const created = await fixture.remote.createInvitation(1_500);
  const runner = fixture.runner();
  await assert.rejects(pairRunner(runner, pairOptions(created.text)), (error: PairingError) => error.reason === "expired");
  assert.equal(stateOf(created.id), "expired");
  assert.equal(fixture.remote.confirmPairing(created.id).ok, false);
  assert.throws(() => decodeInvitation(created.text), /expired/);
});

test("a listener with another key than the invitation's pin: the runner sends nothing", async () => {
  const created = await fixture.remote.createInvitation();
  const forged = encodeInvitation({ ...decodeInvitation(created.text), pin: keyPin(generateKeyPair().publicKey) });
  await assert.rejects(pairRunner(fixture.runner(), pairOptions(forged)), (error: PairingError) => error.reason === "pin_mismatch");
  assert.equal(stateOf(created.id), "open");
  fixture.remote.revokeInvitation(created.id);
});

test("the right code without proof of the key, or with a proof from another connection: refused, the invitation is spent", async () => {
  for (const change of [
    (request: Record<string, unknown>) => ({ ...request, proof: signProof(generateKeyPair().privateKey, Buffer.alloc(32), "pair") }),
    (request: Record<string, unknown>, exporter: Buffer) => ({ ...request, proof: signProof(generateKeyPair().privateKey, exporter, "pair") }),
  ]) {
    const created = await fixture.remote.createInvitation();
    const reply = await rawPair(created.text, change);
    assert.equal(reply?.reason, "protocol_error");
    assert.equal(stateOf(created.id), "void");
  }
});

test("another major protocol version is refused with the side to update", async () => {
  const created = await fixture.remote.createInvitation();
  const reply = await rawPair(created.text, (request) => ({ ...request, protocol: { major: PROTOCOL_VERSION.major + 1, minor: 0 } }));
  assert.deepEqual({ reason: reply?.reason, update: reply?.update }, { reason: "version", update: "orchestrator" });
  assert.equal(stateOf(created.id), "open");
  fixture.remote.revokeInvitation(created.id);
});

test("exactly one orchestrator per runner: a paired runner refuses a second pairing until it is unpaired", async () => {
  const { runner } = await fixture.pairedRunner();
  const created = await fixture.remote.createInvitation();
  await assert.rejects(pairRunner(runner, pairOptions(created.text)), /paired with an orchestrator already/);
  assert.equal(stateOf(created.id), "open");
  assert.equal(runner.unpair(), true);
  assert.equal(runner.pairing, undefined);
  fixture.remote.revokeInvitation(created.id);
  assert.deepEqual(runner.audit.read().map((entry) => entry.event), ["unpaired", "paired"]);
});

test("renewal: a new key proven on the control connection; old and new certificate both work until the old expires", async () => {
  const { runner, deviceId } = await fixture.pairedRunner();
  const control = await runner.connect();
  const serverSide = await fixture.waitFor(() => fixture.accepted.find((entry) => entry.device.id === deviceId)?.socket);
  const offer = runner.prepareRenewal(control.socket);

  // A proof made on another connection is refused.
  const other = await runner.connect();
  assert.throws(() => fixture.remote.renewDevice(deviceId, serverSide, runner.prepareRenewal(other.socket).publicKey, offer.proof), /proof/);
  other.socket.destroy();

  const fresh = runner.prepareRenewal(control.socket);
  const certificate = fixture.remote.renewDevice(deviceId, serverSide, fresh.publicKey, fresh.proof);
  assert.throws(() => runner.installCertificate(fixture.remote.pki.issueDeviceCertificate(deviceId, generateKeyPair().publicKey).certificate), /not for this device's key/);
  runner.installCertificate(certificate);
  control.socket.destroy();
  assert.equal(fixture.remote.devices.get(deviceId)?.certificates.length, 2);

  const renewed = await runner.connect();
  assert.equal(await outcome(renewed.socket, 300), "hello");
});

test("listener key change: runners that took the new pin follow, others are refused by their own pin check", async () => {
  const informed = await fixture.pairedRunner("Informed");
  const uninformed = await fixture.pairedRunner("Uninformed");
  const oldPin = keyPin(fixture.remote.pki.listenerPublicKey);
  const pins = fixture.remote.beginListenerRotation();
  assert.deepEqual(pins.length, 2);
  assert.throws(() => informed.runner.setPins([pins[1]!], oldPin), /include the key of this connection/);
  informed.runner.setPins(pins, oldPin);

  const after = await fixture.remote.completeListenerRotation();
  assert.deepEqual(after, [pins[1]]);
  const connected = await informed.runner.connect();
  assert.equal(await outcome(connected.socket, 300), "hello");
  await assert.rejects(uninformed.runner.connect(), { name: "PinMismatchError" });
  assert.equal(uninformed.runner.audit.read()[0]?.event, "connection.pin_mismatch");
});
