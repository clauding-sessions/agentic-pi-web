// The listeners on a further address (the WireGuard address, T12.6): bound
// on the same port where it can be, left out while its tunnel is down, and
// handed to runners in the invitation and at pairing. A runner that knows
// only the further address connects through it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Fixture } from "./fixture.test-support.ts";
import { decodeInvitation, encodeInvitation } from "./invitation.ts";
import { pairRunner } from "./runner-pair.ts";

// 127.0.0.2 is a local address on Linux only.
const skip = process.platform !== "linux";
const fixture = new Fixture();
const DOWN = "10.255.77.1";
before(async () => {
  if (!skip) await fixture.remote.start({ host: "127.0.0.1", port: 0, pairingPort: 0, extraHosts: ["127.0.0.2", DOWN, "127.0.0.1"] });
});
after(() => fixture.close());

test("the listener binds the further address on its port; one whose tunnel is down is missing", { skip }, async () => {
  const port = fixture.remote.address!.port;
  assert.deepEqual(fixture.remote.listener.addresses, [
    { host: "127.0.0.1", port },
    { host: "127.0.0.2", port },
  ]);
  assert.deepEqual(fixture.remote.missingHosts, [DOWN]);
  await fixture.remote.bindExtraHosts();
  assert.deepEqual(fixture.remote.missingHosts, [DOWN], "still down");
});

test("the invitation and the pairing name every bound address; a runner connects through the further one", { skip }, async () => {
  const created = await fixture.remote.createInvitation();
  const invitation = decodeInvitation(created.text);
  assert.deepEqual(invitation.addresses.map((a) => a.host), ["127.0.0.1", "127.0.0.2"]);
  assert.equal(invitation.addresses[0]!.port, invitation.addresses[1]!.port);
  const runner = fixture.runner();
  const paired = pairRunner(runner, { invitation: created.text, name: "Far box", software: "0.1.0", onVerification: () => undefined });
  await fixture.waitFor(() => fixture.remote.invitations.list().find((e) => e.id === created.id && e.state === "claimed"));
  assert.equal(fixture.remote.confirmPairing(created.id).ok, true);
  const state = await paired;
  const port = fixture.remote.address!.port;
  assert.deepEqual(state.addresses, [
    { host: "127.0.0.1", port },
    { host: "127.0.0.2", port },
  ]);

  // The tunnel address is tried first once it is added (pi2web-runner wireguard setup).
  assert.equal(runner.addAddress({ host: "127.0.0.2", port }), true);
  assert.deepEqual(runner.pairing!.addresses[0], { host: "127.0.0.2", port });
  assert.equal(runner.pairing!.addresses.length, 2, "no duplicate");
  const connected = await runner.connect(5_000);
  assert.deepEqual(connected.address, { host: "127.0.0.2", port });
  connected.socket.destroy();
  assert.equal(fixture.runner().addAddress({ host: "127.0.0.2", port }), false, "not paired");
});

test("a runner that pairs through the further address tries it first afterwards", { skip }, async () => {
  const created = await fixture.remote.createInvitation();
  // The first address does not answer from here (the orchestrator's LAN, seen from outside).
  const invitation = decodeInvitation(created.text);
  const text = encodeInvitation({ ...invitation, addresses: [{ host: "127.0.0.1", port: 9 }, invitation.addresses[1]!] });
  const runner = fixture.runner();
  const paired = pairRunner(runner, { invitation: text, name: "Tunnel box", software: "0.1.0", onVerification: () => undefined });
  await fixture.waitFor(() => fixture.remote.invitations.list().find((e) => e.id === created.id && e.state === "claimed"));
  assert.equal(fixture.remote.confirmPairing(created.id).ok, true);
  const port = fixture.remote.address!.port;
  assert.deepEqual((await paired).addresses, [
    { host: "127.0.0.2", port },
    { host: "127.0.0.1", port },
  ]);
});

test("the further addresses change while the listener runs: the main address and its connections stay", { skip }, async () => {
  const { runner } = await fixture.pairedRunner("Both box");
  const port = fixture.remote.address!.port;
  const lan = await runner.connect(5_000);
  assert.equal(lan.address.host, "127.0.0.1");
  runner.addAddress({ host: "127.0.0.2", port });
  const tunnel = await runner.connect(5_000);
  assert.equal(tunnel.address.host, "127.0.0.2");
  const tunnelClosed = new Promise((resolve) => tunnel.socket.once("close", resolve));

  await fixture.remote.setExtraHosts([]);
  assert.deepEqual(fixture.remote.listener.addresses, [{ host: "127.0.0.1", port }]);
  assert.deepEqual(fixture.remote.missingHosts, []);
  await tunnelClosed;
  assert.equal(lan.socket.destroyed, false, "the LAN connection stays");

  await fixture.remote.setExtraHosts(["127.0.0.2"]);
  assert.deepEqual(fixture.remote.listener.addresses.map((a) => a.host), ["127.0.0.1", "127.0.0.2"]);
  const again = await runner.connect(5_000);
  assert.equal(again.address.host, "127.0.0.2");
  again.socket.destroy();
  lan.socket.destroy();
  await assert.rejects(fixture.remote.setExtraHosts(["8.8.8.8"]), /not a LAN or WireGuard address/);
});
