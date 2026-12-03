// The bridge channel end to end inside one process: the real extension code
// against the real host, with a stand-in for pi's extension API.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { installBridge, parseServerFrame, type BridgeStore } from "./extension.ts";
import { BridgeHost, type BridgeEvent } from "./host.ts";
import { Peer } from "./peer.ts";
import { BRIDGE_PROTOCOL, ENV_SOCKET, ENV_TOKEN } from "./protocol.ts";
import type { ExtensionApi, ExtensionContext } from "./pi-api.ts";

let parent: string;
let host: BridgeHost;
const warnings: string[] = [];

before(async () => {
  parent = mkdtempSync(join(tmpdir(), "p2w-bt-"));
  host = await BridgeHost.listen({ log: { warn: (m) => warnings.push(m) }, parentDir: parent, helloTimeoutMs: 200 });
});
after(async () => {
  await host.close();
  rmSync(parent, { recursive: true, force: true });
});

type Handler = (event: { reason: string }, ctx: ExtensionContext) => unknown;

function fakePi(): ExtensionApi & { fire(event: string, payload: { reason: string }, ctx?: ExtensionContext): void; events: string[] } {
  const handlers = new Map<string, Handler[]>();
  return {
    events: [],
    on(event: string, handler: Handler) {
      this.events.push(event);
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    fire(event, payload, ctx = context("s-1")) {
      for (const handler of handlers.get(event) ?? []) handler(payload, ctx);
    },
  } as ExtensionApi & { fire(event: string, payload: { reason: string }, ctx?: ExtensionContext): void; events: string[] };
}

function context(sessionId: string, prompt: unknown = "You are pi."): ExtensionContext {
  return {
    cwd: "/work",
    sessionManager: { getSessionId: () => sessionId, getSessionFile: () => `/sessions/${sessionId}.jsonl` },
    getSystemPrompt: () => prompt as string,
  };
}

function nextEvent(link: ReturnType<BridgeHost["issue"]>): Promise<BridgeEvent> {
  return new Promise((resolve) => {
    const off = link.onEvent((event) => {
      off();
      resolve(event);
    });
  });
}

function rawClient(): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(host.socketPath, () => resolve(socket));
    socket.once("error", reject);
  });
}

function closed(socket: Socket): Promise<void> {
  return new Promise((resolve) => (socket.destroyed ? resolve() : socket.once("close", () => resolve())));
}

test("the socket lives in a folder only the user can open", () => {
  assert.equal(statSync(dirname(host.socketPath)).mode & 0o777, 0o700);
});

test("round trip: the extension connects with its token, answers requests and reports its session", async () => {
  const link = host.issue("s-1");
  const env = { ...link.env, OTHER: "kept" };
  const store: BridgeStore = {};
  const pi = fakePi();
  installBridge(pi, env, store);
  assert.deepEqual(env, { OTHER: "kept" }, "token and socket are gone from pi's environment");
  assert.equal(link.state, "waiting");

  const session = nextEvent(link);
  pi.fire("session_start", { reason: "startup" });
  assert.deepEqual(await session, { event: "session", data: { reason: "startup", sessionId: "s-1", sessionFile: "/sessions/s-1.jsonl", cwd: "/work" } });
  assert.equal(link.state, "connected");
  assert.deepEqual(await link.request("ping", {}), { sessionId: "s-1" });
  assert.deepEqual(await link.request("systemPrompt", {}), { systemPrompt: "You are pi." });

  // pi replaces the runtime (new session): the factory runs again, the connection stays.
  pi.fire("session_shutdown", { reason: "new" });
  await assert.rejects(link.request("systemPrompt", {}), /No session is active/);
  const pi2 = fakePi();
  installBridge(pi2, {}, store);
  pi2.fire("session_start", { reason: "new" }, context("s-2", "Second."));
  assert.deepEqual(await link.request("systemPrompt", {}), { systemPrompt: "Second." });
  assert.equal(link.session?.sessionId, "s-2");

  link.revoke();
  assert.equal(link.state, "closed");
  await assert.rejects(link.request("ping", {}), /closed/);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.state?.peer?.isClosed, true, "the bridge sees the connection end");
});

test("a request waits for the bridge to connect, within its deadline", async () => {
  const link = host.issue("late");
  const pending = link.request("ping", {}, { timeoutMs: 2_000 });
  const pi = fakePi();
  installBridge(pi, { ...link.env }, {});
  setTimeout(() => pi.fire("session_start", { reason: "startup" }), 50);
  assert.deepEqual(await pending, { sessionId: "s-1" });
  await assert.rejects(host.issue("never").request("ping", {}, { timeoutMs: 50 }), /did not connect in time/);
  link.revoke();
});

test("an answer of the wrong shape is rejected, not passed on", async () => {
  const link = host.issue("bad");
  const pi = fakePi();
  installBridge(pi, { ...link.env }, {});
  pi.fire("session_start", { reason: "startup" }, context("s-3", { not: "a string" }));
  await assert.rejects(link.request("systemPrompt", {}), /invalid answer/);
  link.revoke();
});

test("without the server's variables the extension does nothing", () => {
  const pi = fakePi();
  installBridge(pi, { [ENV_SOCKET]: host.socketPath }, {});
  assert.deepEqual(pi.events, []);
});

test("a wrong token is refused and leaves the process's link waiting", async () => {
  const link = host.issue("victim");
  const socket = await rawClient();
  socket.write(`${JSON.stringify({ type: "hello", protocol: BRIDGE_PROTOCOL, token: "A".repeat(43), pid: 1 })}\n`);
  await closed(socket);
  assert.equal(link.state, "waiting");
  assert.ok(warnings.some((w) => w.includes("unknown or used token")));
  link.revoke();
});

test("a revoked token no longer connects", async () => {
  const link = host.issue("ended");
  link.revoke();
  const socket = await rawClient();
  socket.write(`${JSON.stringify({ type: "hello", protocol: BRIDGE_PROTOCOL, token: link.env[ENV_TOKEN], pid: 1 })}\n`);
  await closed(socket);
});

test("one connection per token: a second hello while the first is open is refused", async () => {
  const link = host.issue("once");
  const pi = fakePi();
  installBridge(pi, { ...link.env }, {});
  pi.fire("session_start", { reason: "startup" });
  await link.request("ping", {});
  const socket = await rawClient();
  socket.write(`${JSON.stringify({ type: "hello", protocol: BRIDGE_PROTOCOL, token: link.env[ENV_TOKEN], pid: 1 })}\n`);
  await closed(socket);
  assert.deepEqual(await link.request("ping", {}), { sessionId: "s-1" }, "the first connection still works");
  link.revoke();
});

test("before the hello: anything else, silence, or a large frame ends the connection", async () => {
  const link = host.issue("probe");
  const asRequest = await rawClient();
  asRequest.write(`${JSON.stringify({ type: "request", id: "1", method: "ping" })}\n`);
  await closed(asRequest);

  const silent = await rawClient();
  await closed(silent); // helloTimeoutMs: 200

  const big = await rawClient();
  big.write("x".repeat(8 * 1024));
  await closed(big);

  const wrongProtocol = await rawClient();
  wrongProtocol.write(`${JSON.stringify({ type: "hello", protocol: 99, token: link.env[ENV_TOKEN], pid: 1 })}\n`);
  await closed(wrongProtocol);
  assert.equal(link.state, "waiting");
  link.revoke();
});

test("after the hello: invalid JSON or a second hello ends the connection; the process may connect again", async () => {
  const link = host.issue("again");
  for (const bad of ["{oops", JSON.stringify({ type: "hello", protocol: BRIDGE_PROTOCOL, token: link.env[ENV_TOKEN], pid: 1 })]) {
    const socket = await rawClient();
    const peer = new Peer(socket, { parse: parseServerFrame, idPrefix: "t" });
    const welcomed = new Promise<void>((resolve) => (peer.onFrame = (frame) => frame.type === "welcome" && resolve()));
    peer.send({ type: "hello", protocol: BRIDGE_PROTOCOL, token: link.env[ENV_TOKEN] ?? "", pid: 1 });
    await welcomed;
    assert.equal(link.state, "connected");
    socket.write(`${bad}\n`);
    await closed(socket);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(link.state, "waiting");
  }
  link.revoke();
});

test("the bridge can ask the server; handlers registered later apply to open connections", async () => {
  const link = host.issue("asks");
  const socket = await rawClient();
  const peer = new Peer(socket, { parse: parseServerFrame, idPrefix: "t" });
  const welcomed = new Promise<void>((resolve) => (peer.onFrame = () => resolve()));
  peer.send({ type: "hello", protocol: BRIDGE_PROTOCOL, token: link.env[ENV_TOKEN] ?? "", pid: 1 });
  await welcomed;
  await assert.rejects(peer.request("echo", { a: 1 }, 1_000), /Unknown method: echo/);
  host.handle("echo", (from, params) => ({ from: from.label, params }));
  assert.deepEqual(await peer.request("echo", { a: 1 }, 1_000), { from: "asks", params: { a: 1 } });
  host.handle("fails", () => {
    throw new Error("x".repeat(1_000));
  });
  await assert.rejects(peer.request("fails", {}, 1_000), (error: Error) => error.message.length === 300);
  link.revoke();
  await closed(socket);
});

test("an event of the wrong shape is ignored", async () => {
  const link = host.issue("events");
  const socket = await rawClient();
  const peer = new Peer(socket, { parse: parseServerFrame, idPrefix: "t" });
  const welcomed = new Promise<void>((resolve) => (peer.onFrame = () => resolve()));
  peer.send({ type: "hello", protocol: BRIDGE_PROTOCOL, token: link.env[ENV_TOKEN] ?? "", pid: 1 });
  await welcomed;
  const seen: BridgeEvent[] = [];
  link.onEvent((event) => seen.push(event));
  peer.send({ type: "event", event: "session", data: { reason: "startup" } });
  peer.send({ type: "event", event: "unknown", data: {} });
  peer.send({ type: "event", event: "session", data: { reason: "startup", sessionId: "ok", sessionFile: null, cwd: "/" } });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(seen.map((e) => e.data), [{ reason: "startup", sessionId: "ok", sessionFile: null, cwd: "/" }]);
  link.revoke();
});

test("the extension accepts only the server's frame types", () => {
  assert.equal(parseServerFrame({ type: "hello", protocol: 1, token: "x", pid: 1 }), undefined);
  assert.equal(parseServerFrame({ type: "request", id: "x".repeat(65), method: "ping" }), undefined);
  assert.equal(parseServerFrame({ type: "response", id: "1", error: 5 }), undefined);
  assert.equal(parseServerFrame([]), undefined);
  assert.deepEqual(parseServerFrame({ type: "request", id: "1", method: "ping", params: {} }), { type: "request", id: "1", method: "ping", params: {} });
});
