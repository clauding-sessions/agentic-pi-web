// The hub against the bridge's own client code, without pi (the real pi:
// bridge.integration.test.ts).
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { connect } from "node:net";
import { dirname } from "node:path";
import { test } from "node:test";
import { ENV_SOCKET, ENV_TOKEN, MAX_HELLO_BYTES, PROTOCOL_VERSION } from "@pi2web/bridge";
import bridge, { connectBridge, type BridgeApi, type BridgeContext } from "@pi2web/bridge/extension";
import { BridgeHub, type BridgeLink } from "./bridge-hub.ts";

async function hub(t: { after(fn: () => unknown): void }, warnings: string[] = []) {
  const h = await BridgeHub.start({ warn: (m) => warnings.push(m) }, { helloTimeoutMs: 200 });
  t.after(() => h.close());
  return h;
}

const credentials = (link: BridgeLink) => ({ socket: link.env[ENV_SOCKET]!, token: link.env[ENV_TOKEN]! });

/** Sends raw bytes and resolves with what came back before the hub hung up. */
function raw(socketPath: string, bytes: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(socketPath, () => socket.write(bytes));
    let reply = "";
    socket.on("data", (chunk) => (reply += chunk.toString()));
    socket.on("error", () => {});
    socket.on("close", () => resolve(reply));
  });
}

test("the socket lives in a folder only this user can enter", async (t) => {
  const h = await hub(t);
  assert.equal(statSync(dirname(h.socketPath)).mode & 0o777, 0o700);
  assert.equal(statSync(h.socketPath).mode & 0o777, 0o600);
});

test("roundtrip: the server asks the bridge, the bridge asks the server, events arrive", async (t) => {
  const h = await hub(t);
  const asked: BridgeLink[] = [];
  h.handle("echo", (link, params) => {
    asked.push(link);
    return { echo: params };
  });
  const link = h.issue();
  const peer = await connectBridge(credentials(link));
  peer.handle("ping", () => ({ pid: 7, sessionId: "s" }));
  assert.equal(link.connected, true);
  assert.deepEqual(await link.request("ping", undefined), { pid: 7, sessionId: "s" });
  assert.deepEqual(await peer.request("echo", [1, 2], 1_000), { echo: [1, 2] });
  assert.deepEqual(asked, [link], "the handler learns which process asked");
  const event = new Promise((resolve) => link.onEvent(resolve));
  peer.emit("status", { ok: true });
  assert.deepEqual(await event, { type: "event", name: "status", data: { ok: true } });
});

test("an answer that does not fit the method's schema is refused", async (t) => {
  const h = await hub(t);
  const link = h.issue();
  const peer = await connectBridge(credentials(link));
  peer.handle("system_prompt", () => ({ systemPrompt: 42 }));
  await assert.rejects(link.request("system_prompt", undefined), /invalid answer to system_prompt/);
});

test("an unknown, revoked or malformed secret gets no welcome", async (t) => {
  const h = await hub(t);
  const link = h.issue();
  await assert.rejects(connectBridge({ ...credentials(link), token: "guess" }, 1_000), /closed/);
  h.revoke(link);
  await assert.rejects(connectBridge(credentials(link), 1_000), /closed/);
  const other = h.issue();
  const { token } = credentials(other);
  assert.equal(await raw(h.socketPath, `${JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, token, pid: -1 })}\n`), "");
  assert.equal(other.connected, false);
});

test("another protocol version is refused and logged", async (t) => {
  const warnings: string[] = [];
  const h = await hub(t, warnings);
  const { token } = credentials(h.issue());
  assert.equal(await raw(h.socketPath, `${JSON.stringify({ type: "hello", protocol: 99, token, pid: 5 })}\n`), "");
  assert.match(warnings.join(), /protocol 99/);
});

test("silence, an oversized hello and junk before the hello end the connection", async (t) => {
  const h = await hub(t);
  const started = Date.now();
  assert.equal(await raw(h.socketPath, ""), "");
  assert.ok(Date.now() - started >= 150, "waited for the hello timeout");
  assert.equal(await raw(h.socketPath, "x".repeat(MAX_HELLO_BYTES + 1)), "");
  assert.equal(await raw(h.socketPath, "not json\n"), "");
});

test("a second load of the bridge in the same process replaces the first connection", async (t) => {
  const h = await hub(t);
  const link = h.issue();
  const first = await connectBridge(credentials(link));
  let connects = 0;
  link.onConnect(() => connects++);
  const second = await connectBridge(credentials(link));
  second.handle("ping", () => ({ pid: 2 }));
  await first.records.closed;
  assert.equal(connects, 1);
  assert.deepEqual(await link.request("ping", undefined), { pid: 2 });
});

test("the extension takes its secret out of the environment and serves pi's context", async (t) => {
  const h = await hub(t);
  const link = h.issue();
  Object.assign(process.env, link.env);
  const handlers = new Map<string, (event: unknown, ctx: BridgeContext) => unknown>();
  const commands = new Map<string, Parameters<BridgeApi["registerCommand"]>[1]>();
  const api: BridgeApi = { on: (event, handler) => void handlers.set(event, handler), registerCommand: (name, options) => void commands.set(name, options) };
  bridge(api);
  assert.equal(process.env[ENV_TOKEN], undefined);
  assert.equal(process.env[ENV_SOCKET], undefined);
  const ctx: BridgeContext = { getSystemPrompt: () => "You are pi.", sessionManager: { getSessionId: () => "abc" }, modelRegistry: {} as BridgeContext["modelRegistry"] };
  await handlers.get("session_start")!({ reason: "startup" }, ctx);
  assert.deepEqual(await link.request("system_prompt", undefined), { systemPrompt: "You are pi." });
  assert.deepEqual(await link.request("ping", undefined), { pid: process.pid, sessionId: "abc" });

  // A tree navigation: armed over the channel, run by the command pi gets as a prompt, its outcome read once.
  const { command } = await link.request("tree_arm", { targetId: "e1", summarize: false });
  const [name, nonce] = command.slice(1).split(" ");
  const moves: unknown[] = [];
  await commands.get(name!)!.handler(nonce!, { navigateTree: (targetId, options) => (moves.push([targetId, options]), Promise.resolve({ cancelled: false })) });
  assert.deepEqual(moves, [["e1", { summarize: false }]]);
  assert.deepEqual(await link.request("tree_outcome", { nonce: nonce! }), { cancelled: false });
  assert.deepEqual(await link.request("tree_outcome", { nonce: nonce! }), { error: "pi did not run the navigation." }, "read once");

  // pi loads the extension again on /reload: the secret is gone from the environment, the new load still connects.
  await handlers.get("session_shutdown")!({ reason: "reload" }, ctx);
  while (link.connected) await new Promise((resolve) => setTimeout(resolve, 5));
  const reloaded = new Map<string, (event: unknown, ctx: BridgeContext) => unknown>();
  bridge({ on: (event, handler) => void reloaded.set(event, handler), registerCommand: () => {} });
  await reloaded.get("session_start")!({ reason: "reload" }, { ...ctx, getSystemPrompt: () => "Reloaded." });
  assert.deepEqual(await link.request("system_prompt", undefined), { systemPrompt: "Reloaded." });
  await reloaded.get("session_shutdown")!({ reason: "quit" }, ctx);
});
