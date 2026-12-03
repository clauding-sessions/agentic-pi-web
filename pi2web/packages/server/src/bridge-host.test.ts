import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { connect } from "node:net";
import { dirname } from "node:path";
import { test, type TestContext } from "node:test";
import { ENV_KEY_FILE, ENV_SOCKET, TO_BRIDGE, TO_SERVER } from "@pi2web/bridge";
import { Peer } from "@pi2web/bridge/channel";
import { connectPeer } from "@pi2web/bridge/extension";
import { z } from "zod";
import { BridgeHost, type BridgeLink } from "./bridge-host.ts";

const SESSION = { id: "s1", cwd: "/tmp", reason: "startup" };

function host(t: TestContext): { host: BridgeHost; warnings: string[] } {
  const warnings: string[] = [];
  const bridgeHost = new BridgeHost({ log: { warn: (m) => warnings.push(m) } });
  t.after(() => bridgeHost.close());
  return { host: bridgeHost, warnings };
}

/** What the extension gets: the socket and the key from its file. */
function credentials(link: BridgeLink): { socket: string; key: string } {
  return { socket: link.env[ENV_SOCKET]!, key: readFileSync(link.env[ENV_KEY_FILE]!, "utf8") };
}

test("a pi process gets the extension, a private socket and a key file only it can read", (t) => {
  const { host: bridgeHost } = host(t);
  const link = bridgeHost.issue()!;
  t.after(() => link.dispose());
  assert.equal(link.args[0], "--extension");
  assert.match(link.args[1]!, /packages\/bridge\/src\/index\.ts$/);
  assert.equal(statSync(dirname(link.env[ENV_SOCKET]!)).mode & 0o777, 0o700);
  assert.equal(statSync(link.env[ENV_KEY_FILE]!).mode & 0o777, 0o600);
  assert.match(readFileSync(link.env[ENV_KEY_FILE]!, "utf8"), /^[0-9a-f]{64}$/);
  // Every process its own key.
  const other = bridgeHost.issue()!;
  t.after(() => other.dispose());
  assert.notEqual(credentials(other).key, credentials(link).key);
});

test("a request sent the moment the bridge connects is answered", async (t) => {
  const { host: bridgeHost } = host(t);
  const link = bridgeHost.issue()!;
  t.after(() => link.dispose());
  // A route waiting for a restarting pi asks as soon as the link connects: that request
  // can arrive in the same chunk as the welcome, before connectPeer returns.
  const answered = new Promise((resolve, reject) => {
    link.onChange((connected) => {
      if (connected) link.request(TO_BRIDGE.ping, undefined, z.object({ pong: z.literal(true) })).then(resolve, reject);
    });
  });
  const peer = await connectPeer(credentials(link), SESSION, (channel) => channel.handle(TO_BRIDGE.ping, () => ({ pong: true })));
  assert.ok(peer);
  t.after(() => peer.close());
  assert.deepEqual(await answered, { pong: true });
});

test("roundtrip: the server asks the bridge and the bridge asks the server", async (t) => {
  const { host: bridgeHost } = host(t);
  const link = bridgeHost.issue()!;
  t.after(() => link.dispose());
  const changes: boolean[] = [];
  link.onChange((connected) => changes.push(connected));
  const peer = await connectPeer(credentials(link), SESSION);
  assert.ok(peer);
  t.after(() => peer.close());
  peer.handle(TO_BRIDGE.ping, () => ({ pong: true }));
  assert.equal(link.connected, true);
  assert.deepEqual(link.session, SESSION);
  assert.deepEqual(await link.request(TO_BRIDGE.ping, undefined, z.object({ pong: z.literal(true) })), { pong: true });
  assert.deepEqual(await peer.request(TO_SERVER.ping), { pong: true });
  // An answer of the wrong shape is refused, not passed on.
  await assert.rejects(link.request(TO_BRIDGE.ping, undefined, z.object({ other: z.string() })), { code: "bad_answer" });
  peer.close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(link.connected, false);
  assert.deepEqual(changes, [true, false]);
  await assert.rejects(link.request(TO_BRIDGE.ping, undefined, z.unknown()), { code: "closed" });
});

test("a key holds one connection at a time; after it closes, the bridge may come back", async (t) => {
  const { host: bridgeHost, warnings } = host(t);
  const link = bridgeHost.issue()!;
  t.after(() => link.dispose());
  const creds = credentials(link);
  const first = await connectPeer(creds, SESSION);
  assert.ok(first);
  assert.equal(await connectPeer(creds, { ...SESSION, id: "intruder" }), undefined);
  assert.equal(link.session?.id, "s1");
  assert.equal(warnings.length, 1);
  first.close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  // pi replaced the session (new, fork, reload): a new instance connects with the same key.
  const second = await connectPeer(creds, { ...SESSION, id: "s2", reason: "new" });
  assert.ok(second);
  t.after(() => second.close());
  assert.equal(link.session?.id, "s2");
});

test("unknown keys, bad hellos and other versions are refused; a disposed link's key stops working", async (t) => {
  const { host: bridgeHost } = host(t);
  const link = bridgeHost.issue()!;
  const creds = credentials(link);
  assert.equal(await connectPeer({ ...creds, key: "cd".repeat(32) }, SESSION), undefined);
  for (const hello of [{ t: "hello", v: 1, key: creds.key }, { t: "hello", v: 2, key: creds.key, pid: 1, session: SESSION }, { t: "req", id: 1, m: "ping" }]) {
    const peer = new Peer(connect(creds.socket));
    t.after(() => peer.close());
    peer.send(hello as never);
    assert.equal((await peer.expect(1_000)).t, "refused");
    await peer.closed;
  }
  link.dispose();
  assert.equal(existsSync(link.env[ENV_KEY_FILE]!), false);
  assert.equal(await connectPeer(creds, SESSION), undefined);
});

test("a connection that never says hello is closed", { timeout: 10_000 }, async (t) => {
  const { host: bridgeHost } = host(t);
  const link = bridgeHost.issue()!;
  t.after(() => link.dispose());
  const peer = new Peer(connect(link.env[ENV_SOCKET]!));
  const started = Date.now();
  await peer.closed;
  assert.ok(Date.now() - started >= 4_000);
});

test("closing the host removes the socket directory", async (t) => {
  const { host: bridgeHost } = host(t);
  const link = bridgeHost.issue()!;
  const dir = dirname(link.env[ENV_SOCKET]!);
  await bridgeHost.close();
  assert.equal(existsSync(dir), false);
  assert.equal(bridgeHost.issue(), undefined);
});

test("waitConnected resolves when the bridge comes, false after the timeout", async (t) => {
  const { host: bridgeHost } = host(t);
  const link = bridgeHost.issue()!;
  t.after(() => link.dispose());
  assert.equal(await link.waitConnected(30), false);
  const waiting = link.waitConnected(2_000);
  const peer = await connectPeer(credentials(link), SESSION);
  t.after(() => peer?.close());
  assert.equal(await waiting, true);
});
