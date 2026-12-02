// The hub with the bridge's own client code standing in for pi: handoff,
// handshake, both directions, and every way a connection is refused.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { test } from "node:test";
import { z } from "zod";
import { connect } from "@pi2web/bridge/connect";
import { takeCredentials, type Credentials } from "@pi2web/bridge/handoff";
import { BRIDGE_PROTOCOL, type RequestHandler } from "@pi2web/bridge/wire";
import { BridgeHub, type BridgeLaunch } from "./bridge.ts";

const KEPT = Symbol.for("pi2web.bridge.credentials");

function hub(t: { after(fn: () => unknown): void }, options: { helloTimeoutMs?: number } = {}) {
  const warnings: string[] = [];
  const h = new BridgeHub({ log: { warn: (m) => warnings.push(m) }, ...options });
  t.after(() => h.close());
  return { hub: h, warnings };
}

/** What the extension does at load: read and delete the handoff file. */
function credentialsOf(launch: BridgeLaunch): Credentials {
  Reflect.deleteProperty(globalThis, KEPT);
  const credentials = takeCredentials({ ...launch.env });
  Reflect.deleteProperty(globalThis, KEPT);
  assert.ok(credentials);
  return credentials;
}

function raw(path: string): { socket: Socket; closed: Promise<void>; received: () => string } {
  const socket = createConnection(path);
  let data = "";
  socket.on("data", (d) => (data += d));
  socket.on("error", () => {});
  return { socket, closed: new Promise((resolve) => socket.once("close", () => resolve())), received: () => data };
}

test("launch hands over a private file naming the socket, and the extension's arguments", async (t) => {
  const { hub: h } = hub(t);
  await h.listening;
  assert.equal(statSync(h.dir).mode & 0o777, 0o700);
  const launch = h.launch();
  assert.deepEqual(launch.args.slice(0, 1), ["--extension"]);
  assert.match(launch.args[1] ?? "", /packages\/bridge\/src\/index\.ts$/);
  assert.deepEqual(Object.keys(launch.env), ["P2W_BRIDGE"]);
  const file = launch.env.P2W_BRIDGE ?? "";
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const content = JSON.parse(readFileSync(file, "utf8")) as { v: number; socket: string; token: string };
  assert.equal(content.v, BRIDGE_PROTOCOL);
  assert.equal(content.socket, h.socketPath);
  assert.match(content.token, /^[\w-]{43}$/);
  assert.notEqual(h.launch().env.P2W_BRIDGE, file, "one file and secret per process");
});

test("the extension connects with its secret; requests and events go both ways", async (t) => {
  const { hub: h, warnings } = hub(t);
  const launch = h.launch();
  launch.link.handle("approve", (params) => ({ approved: z.object({ tool: z.string() }).parse(params).tool === "read" }));
  const events: unknown[] = [];
  launch.link.onEvent((name, data) => events.push([name, data]));
  const handlers = new Map<string, RequestHandler>([["ping", () => ({ pid: 1 })]]);
  const peer = await connect(credentialsOf(launch), handlers, 2_000);
  assert.ok(peer);
  t.after(() => peer.close());
  assert.equal(launch.link.connected, true);
  assert.deepEqual(await launch.link.request("ping", undefined, z.object({ pid: z.number() })), { pid: 1 });
  assert.deepEqual(await peer.request("approve", { tool: "read" }), { approved: true });
  peer.emit("session_start", { reason: "startup" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(events, [["session_start", { reason: "startup" }]]);
  await assert.rejects(launch.link.request("ping", undefined, z.object({ pid: z.string() })), /unexpected form/);
  assert.deepEqual(warnings, []);
});

test("a wrong secret, no hello, a big first line or a non-hello first frame is refused", async (t) => {
  const { hub: h, warnings } = hub(t, { helloTimeoutMs: 200 });
  const launch = h.launch();
  const wrong = await connect({ socket: h.socketPath, token: "b".repeat(43) }, new Map(), 2_000);
  assert.equal(wrong, undefined);
  assert.equal(launch.link.connected, false);

  const silent = raw(h.socketPath);
  await silent.closed;
  assert.equal(silent.received(), "", "closed after the hello timeout, nothing said");

  const big = raw(h.socketPath);
  big.socket.write("x".repeat(10_000));
  await big.closed;

  const sneaky = raw(h.socketPath);
  sneaky.socket.write(`${JSON.stringify({ t: "req", id: 1, method: "ping" })}\n`);
  await sneaky.closed;
  assert.equal(sneaky.received(), "");
  assert.equal(warnings.filter((w) => /refused/.test(w)).length, 2);
});

test("the newest connection with a secret wins; a released secret connects no more", async (t) => {
  const { hub: h } = hub(t);
  const launch = h.launch();
  const credentials = credentialsOf(launch);
  const first = await connect(credentials, new Map([["who", () => "first"]]), 2_000);
  const second = await connect(credentials, new Map([["who", () => "second"]]), 2_000);
  assert.ok(first && second);
  await first.closed;
  assert.equal(await launch.link.request("who", undefined, z.string()), "second");

  launch.link.dispose();
  await second.closed;
  assert.equal(await connect(credentials, new Map(), 2_000), undefined);
  await assert.rejects(launch.link.request("who", undefined, z.string(), { connectMs: 20 }), /not connected/);
});

test("a request waits briefly for the bridge to (re)connect", async (t) => {
  const { hub: h } = hub(t);
  const launch = h.launch();
  const credentials = credentialsOf(launch);
  const answer = launch.link.request("who", undefined, z.string(), { connectMs: 2_000 });
  setTimeout(() => void connect(credentials, new Map([["who", () => "late"]]), 2_000), 100);
  assert.equal(await answer, "late");
});

test("close disconnects every bridge and removes the directory with its handoff files", async (t) => {
  const { hub: h } = hub(t);
  const launch = h.launch();
  h.launch();
  const peer = await connect(credentialsOf(launch), new Map(), 2_000);
  assert.ok(peer);
  assert.equal(readdirSync(h.dir).length, 2, "the socket and the unread handoff file");
  // The bridge's socket does not keep a process alive (pi must exit freely): this timer does.
  const alive = setTimeout(() => {}, 5_000);
  await h.close();
  await peer.closed;
  clearTimeout(alive);
  assert.equal(existsSync(h.dir), false);
  assert.throws(() => h.launch(), /closed/);
});
