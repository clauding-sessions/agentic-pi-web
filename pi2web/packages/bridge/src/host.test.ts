// The channel and its server end with a client written here (the real bridge
// in pi: bridge.integration.test.ts). Each refusal is an attack that must fail.
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { test } from "node:test";
import { BridgeHost } from "./host.ts";
import { Channel, MAX_RECORD_BYTES, PROTOCOL_VERSION, SOCKET_ENV, TOKEN_ENV, parseFrame, type Frame } from "./protocol.ts";

type T = { after(fn: () => unknown): void };

async function host(t: T) {
  const warnings: string[] = [];
  const h = await BridgeHost.start({ warn: (m) => warnings.push(m) });
  t.after(() => h.close());
  return { host: h, warnings };
}

/** A client on the host's socket, not yet past the handshake; `socket` writes raw bytes. */
async function client(h: BridgeHost): Promise<{ channel: Channel; socket: Socket }> {
  const socket = connect(h.socketPath);
  await new Promise((resolve, reject) => socket.once("connect", resolve).once("error", reject));
  return { channel: new Channel(socket), socket };
}

async function hello(h: BridgeHost, token: string, protocol = PROTOCOL_VERSION): Promise<{ channel: Channel; socket: Socket; answer: Frame }> {
  const { channel, socket } = await client(h);
  channel.send({ type: "hello", protocol, token });
  const answer = await channel.firstFrame();
  if (answer.type === "welcome") channel.establish();
  return { channel, socket, answer };
}

test("frames: only this protocol's shapes pass", () => {
  assert.deepEqual(parseFrame('{"type":"hello","protocol":1,"token":"x"}'), { type: "hello", protocol: 1, token: "x" });
  assert.deepEqual(parseFrame('{"type":"request","id":3,"method":"ping"}'), { type: "request", id: 3, method: "ping", params: undefined });
  assert.deepEqual(parseFrame('{"type":"response","id":3,"error":"no"}'), { type: "response", id: 3, error: "no" });
  for (const bad of ["", "nope", "[]", "null", '{"type":"other"}', '{"type":"request","id":0,"method":"ping"}', '{"type":"request","id":1.5,"method":"ping"}', '{"type":"request","id":1,"method":"Bad Name"}', '{"type":"hello","protocol":1,"token":' + JSON.stringify("x".repeat(300)) + "}", '{"type":"response","id":1,"error":5}']) {
    assert.equal(parseFrame(bad), undefined, bad);
  }
});

test("a launched process gets its socket and secret; the socket is in a folder only this user can open", async (t) => {
  const { host: h } = await host(t);
  const launch = h.launch("s1");
  assert.equal(launch.args[0], "--extension");
  assert.equal(launch.env[SOCKET_ENV], h.socketPath);
  assert.match(launch.env[TOKEN_ENV] ?? "", /^[0-9a-f]{64}$/);
  assert.notEqual(h.launch("s2").env[TOKEN_ENV], launch.env[TOKEN_ENV]);
  assert.equal(statSync(h.socketPath.replace(/\/[^/]+$/, "")).mode & 0o777, 0o700);
  assert.ok(Buffer.byteLength(h.socketPath) < 100, "fits a Unix socket address on macOS");
});

test("roundtrip: requests both ways and events, after the right secret", async (t) => {
  const { host: h } = await host(t);
  const { link, env } = h.launch("s1");
  const events: unknown[] = [];
  link.onEvent((name, data) => events.push([name, data]));
  const waiting = link.waitConnected(2_000);
  const { channel, answer } = await hello(h, env[TOKEN_ENV] ?? "");
  t.after(() => channel.close());
  assert.deepEqual(answer, { type: "welcome", protocol: PROTOCOL_VERSION });
  assert.equal(await waiting, true);

  channel.handle("ping", (params) => ({ pong: true, params }));
  channel.handle("fails", () => {
    throw new Error("internal detail /home/u/secret");
  });
  assert.deepEqual(await link.request("ping", { n: 1 }), { pong: true, params: { n: 1 } });
  await assert.rejects(link.request("nothing"), /unknown method nothing/);
  await assert.rejects(link.request("fails"), (error: Error) => error.message === "fails failed", "no internal text crosses");

  channel.send({ type: "event", name: "session_start", data: { reason: "startup" } });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(events, [["session_start", { reason: "startup" }]]);
});

test("refused: a wrong or revoked secret, another protocol, a second connection, anything but hello", async (t) => {
  const { host: h, warnings } = await host(t);
  const { link, env } = h.launch("s1");
  const token = env[TOKEN_ENV] ?? "";

  assert.deepEqual((await hello(h, "0".repeat(64))).answer, { type: "refused", reason: "unknown token" });
  assert.deepEqual((await hello(h, token, 2)).answer, { type: "refused", reason: `protocol ${PROTOCOL_VERSION} required` });
  const { channel: other } = await client(h);
  other.send({ type: "event", name: "session_start" });
  assert.deepEqual(await other.firstFrame(), { type: "refused", reason: "expected hello" });

  const first = await hello(h, token);
  assert.equal(first.answer.type, "welcome");
  assert.deepEqual((await hello(h, token)).answer, { type: "refused", reason: "already connected" });
  // pi replaces its session: the old channel closes, the new one may connect with the same secret.
  first.channel.close();
  await new Promise((r) => setTimeout(r, 50));
  const again = await hello(h, token);
  assert.equal(again.answer.type, "welcome");
  assert.equal(link.connected, true);

  link.dispose();
  await again.channel.closed;
  assert.equal(link.connected, false);
  assert.deepEqual((await hello(h, token)).answer, { type: "refused", reason: "unknown token" });
  assert.ok(warnings.length >= 5);
});

test("a peer that breaks the protocol is cut off: garbage, a record over the limit, a second handshake", async (t) => {
  const { host: h } = await host(t);
  const garbage = await client(h);
  garbage.socket.write("not json\n");
  await garbage.channel.closed;

  const { env } = h.launch("s1");
  const twice = await hello(h, env[TOKEN_ENV] ?? "");
  twice.socket.write(`${JSON.stringify({ type: "hello", protocol: 1, token: "again" })}\n`);
  await twice.channel.closed;

  const { env: env2, link } = h.launch("s2");
  const big = await hello(h, env2[TOKEN_ENV] ?? "");
  big.socket.write(`{"type":"event","name":"x","data":"${"a".repeat(MAX_RECORD_BYTES)}"}\n`);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(link.connected, false);
});

test("closing the host revokes every secret and removes its folder", async (t) => {
  const { host: h } = await host(t);
  const { link, env } = h.launch("s1");
  const { channel } = await hello(h, env[TOKEN_ENV] ?? "");
  await h.close();
  await channel.closed;
  assert.equal(link.connected, false);
  assert.equal(existsSync(h.socketPath), false);
  await assert.rejects(link.request("ping"), /not connected/);
});
