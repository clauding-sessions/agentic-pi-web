// The hub against a stand-in for the extension (a bare Peer), so every refusal can be provoked.
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { connect } from "node:net";
import { dirname } from "node:path";
import { test } from "node:test";
import { BRIDGE_PROTOCOL, BRIDGE_SOCKET_ENV, BRIDGE_TOKEN_ENV, Peer } from "@pi2web/bridge";
import { BridgeHub, type BridgeSlot } from "./bridge-hub.ts";

const session = { reason: "startup", sessionId: "s-1", sessionFile: null, cwd: "/tmp" };
const quiet = { warn() {} };

async function hub(t: { after(fn: () => unknown): void }, helloTimeoutMs = 2_000): Promise<BridgeHub> {
  const h = await BridgeHub.start(quiet, { helloTimeoutMs });
  t.after(() => h.close());
  return h;
}

async function dial(h: BridgeHub): Promise<Peer> {
  const socket = connect(h.socketPath);
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  return new Peer(socket);
}

const hello = (slot: BridgeSlot, overrides: Record<string, unknown> = {}) => ({
  token: slot.env[BRIDGE_TOKEN_ENV],
  protocol: BRIDGE_PROTOCOL,
  pid: process.pid,
  session,
  ...overrides,
});

const closedSoon = (peer: Peer) => new Promise<void>((resolve) => peer.onClose(resolve));

test("the socket lives in a private folder; close removes it", async (t) => {
  const h = await hub(t);
  assert.equal(statSync(h.socketPath).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(h.socketPath)).mode & 0o777, 0o700);
  assert.ok(h.socketPath.length < 104, "fits a socket path on macOS");
  await h.close();
  assert.equal(existsSync(h.socketPath), false);
});

test("roundtrip: hello with the slot's token, then requests both ways and notes", async (t) => {
  const h = await hub(t);
  const slot = h.register();
  assert.equal(slot.env[BRIDGE_SOCKET_ENV], h.socketPath);
  h.handle("whoami", (s, params) => ({ same: s === slot, params }));

  // A request made before the bridge connects waits for it.
  const early = slot.request("ping");
  const bridge = await dial(h);
  bridge.handle("ping", () => ({ pong: true }));
  assert.deepEqual(await bridge.request("hello", hello(slot)), { ok: true });
  assert.deepEqual(await early, { pong: true });
  assert.equal(slot.connected, true);
  assert.deepEqual(slot.session, session);

  assert.deepEqual(await bridge.request("whoami", { a: 1 }), { same: true, params: { a: 1 } });
  await assert.rejects(bridge.request("hello", hello(slot)), { message: "Already connected." });

  const notes: unknown[] = [];
  const noted = new Promise<void>((resolve) => slot.onNote((event, data) => (notes.push([event, data]), resolve())));
  const switched = { ...session, reason: "new", sessionId: "s-2" };
  bridge.notify("session", switched);
  await noted;
  assert.deepEqual(notes, [["session", switched]]);
  assert.equal(slot.session?.sessionId, "s-2");
});

test("refused: a wrong token, another protocol, a bad hello, or any method before hello", async (t) => {
  const h = await hub(t);
  const slot = h.register();
  h.handle("whoami", () => "nobody should see this");
  for (const bad of [hello(slot, { token: "x".repeat(43) }), hello(slot, { protocol: BRIDGE_PROTOCOL + 1 }), { token: 1 }, undefined]) {
    const peer = await dial(h);
    const closed = closedSoon(peer);
    await assert.rejects(peer.request("hello", bad), { message: "Refused." });
    await closed;
  }
  const early = await dial(h);
  await assert.rejects(early.request("whoami"), { message: "Unknown method whoami." });
  assert.equal(slot.connected, false);
});

test("a connection that never says hello is closed", async (t) => {
  const h = await hub(t, 100);
  const peer = await dial(h);
  await closedSoon(peer);
});

test("one connection per slot; a disposed slot's token stops working", async (t) => {
  const h = await hub(t);
  const slot = h.register();
  const first = await dial(h);
  await first.request("hello", hello(slot));
  const second = await dial(h);
  await assert.rejects(second.request("hello", hello(slot)), { message: "Refused." });

  const firstClosed = closedSoon(first);
  slot.dispose();
  await firstClosed;
  await assert.rejects(slot.request("ping"), { message: "The bridge is not connected." });
  const third = await dial(h);
  await assert.rejects(third.request("hello", hello(slot)), { message: "Refused." });
});

test("a slot whose bridge never connects answers 'not connected' after the wait", async (t) => {
  const h = await hub(t);
  const slot = h.register();
  await assert.rejects(slot.request("ping", undefined, { connectWaitMs: 30 }), { message: "The bridge is not connected." });
});

test("a method registered later reaches bridges that are connected already", async (t) => {
  const h = await hub(t);
  const slot = h.register();
  const bridge = await dial(h);
  await bridge.request("hello", hello(slot));
  h.handle("late", (s) => s === slot);
  assert.equal(await bridge.request("late"), true);
});

test("a bridge command's job: once, only for its own slot, and never when pi did not run the command", async (t) => {
  const h = await hub(t);
  const slot = h.register();
  const other = h.register();
  const bridge = await dial(h);
  await bridge.request("hello", hello(slot, { session: { ...session, command: "p2w-bridge" } }));
  const stranger = await dial(h);
  await stranger.request("hello", hello(other));

  // pi "runs" the command: the bridge fetches the job for the nonce it was given and reports.
  const sent: string[] = [];
  const result = h.commands.run(slot, async (message) => {
    sent.push(message);
    const nonce = message.split(" ")[1]!;
    await assert.rejects(stranger.request("command_job", { nonce }), { message: "Unknown job." });
    const job = await bridge.request("command_job", { nonce });
    assert.deepEqual(job, { op: "navigate_tree", params: { targetId: "abc" } });
    await assert.rejects(bridge.request("command_job", { nonce }), { message: "Unknown job." }, "a nonce is good once");
    bridge.notify("command_done", { nonce, result: { cancelled: false } });
    return { disposition: "handled" };
  }, "navigate_tree", { targetId: "abc" });
  assert.deepEqual(await result, { cancelled: false });
  assert.match(sent[0]!, /^\/p2w-bridge [\w-]{32}$/);

  const refused = h.commands.run(slot, async (message) => {
    bridge.notify("command_done", { nonce: message.split(" ")[1], error: "Entry x not found" });
    return { disposition: "handled" };
  }, "navigate_tree", { targetId: "x" });
  await assert.rejects(refused, { name: "BridgeError", message: "Entry x not found" });
  // Had pi taken the text for the model, nothing is waited for.
  await assert.rejects(h.commands.run(slot, async () => ({ disposition: "started" }), "navigate_tree", {}), { message: "pi did not run the bridge command." });
  // A slot whose bridge named no command is not asked at all.
  await assert.rejects(h.commands.run(other, async () => ({ disposition: "handled" }), "navigate_tree", {}), { message: "The bridge is not ready in this session." });
});
