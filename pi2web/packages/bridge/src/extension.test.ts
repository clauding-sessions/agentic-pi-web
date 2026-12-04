// The extension against a real BridgeHost, with a stand-in for pi's API.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import bridge, { type BridgeApi, type BridgeContext } from "./extension.ts";
import { BridgeHost, type BridgeChannel } from "./host.ts";

type Handler = Parameters<BridgeApi["on"]>[1];

class FakePi implements BridgeApi {
  readonly handlers = new Map<string, Handler>();
  on(event: string, handler: Handler): void {
    this.handlers.set(event, handler);
  }
  emit(event: "session_start" | "session_shutdown", reason: string, ctx: BridgeContext): void {
    this.handlers.get(event)?.({ reason }, ctx);
  }
}

const context = (sessionId: string, prompt = `prompt of ${sessionId}`): BridgeContext => ({
  cwd: "/work",
  sessionManager: { getSessionId: () => sessionId, getSessionFile: () => `/sessions/${sessionId}.jsonl` },
  getSystemPrompt: () => prompt,
});

function nextNotify(channel: BridgeChannel): Promise<{ method: string; params: unknown }> {
  return new Promise((resolve) => {
    const off = channel.onNotify((method, params) => {
      off();
      resolve({ method, params });
    });
  });
}

let host: BridgeHost;
before(async () => {
  host = await BridgeHost.listen();
});
after(() => host.close());

test("without Pi2Web's variables the bridge registers nothing", () => {
  // Runs first: no earlier load has kept credentials in this process.
  const pi = new FakePi();
  bridge(pi);
  assert.equal(pi.handlers.size, 0);
});

test("takes the secret out of the environment, connects per session runtime, keeps it for a reload", async () => {
  const channel = host.open();
  Object.assign(process.env, channel.env);
  const pi = new FakePi();
  bridge(pi);
  assert.equal(process.env.P2W_BRIDGE_TOKEN, undefined);
  assert.equal(process.env.P2W_BRIDGE_SOCKET, undefined);
  assert.equal(process.env.P2W_BRIDGE_CHANNEL, undefined);
  assert.equal(Object.getOwnPropertySymbols(globalThis).some((s) => Object.getOwnPropertyDescriptor(globalThis, s)?.enumerable), false);

  let notified = nextNotify(channel);
  pi.emit("session_start", "startup", context("one"));
  assert.deepEqual(await notified, { method: "session_start", params: { reason: "startup", sessionId: "one", sessionFile: "/sessions/one.jsonl" } });
  assert.equal(await channel.call("system_prompt"), "prompt of one");
  assert.deepEqual(await channel.call("session"), { sessionId: "one", sessionFile: "/sessions/one.jsonl", cwd: "/work" });
  assert.deepEqual(await channel.call("ping"), { version: 1, pid: process.pid });

  // pi's reload: the old runtime shuts down, a new instance loads without the variables.
  pi.emit("session_shutdown", "reload", context("one"));
  await assert.rejects(channel.call("ping", undefined, { timeoutMs: 100 }), /not connected|disconnected/);
  const reloaded = new FakePi();
  bridge(reloaded);
  notified = nextNotify(channel);
  reloaded.emit("session_start", "reload", context("one", "new prompt"));
  assert.equal((await notified).method, "session_start");
  assert.equal(await channel.call("system_prompt"), "new prompt");
  reloaded.emit("session_shutdown", "quit", context("one"));
  channel.close();
});

test("a server that does not welcome with the same version gets nothing", async () => {
  const { createServer } = await import("node:net");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "p2w-fake-"));
  const path = join(dir, "s");
  const received: string[] = [];
  const closed = new Promise<void>((resolve) => {
    const server = createServer((socket) => {
      socket.on("data", (chunk) => {
        received.push(chunk.toString());
        socket.write(`${JSON.stringify({ type: "welcome", version: 99 })}\n`);
      });
      socket.on("close", () => {
        server.close();
        resolve();
      });
    });
    server.listen(path);
  });
  const channel = host.open();
  Object.assign(process.env, { ...channel.env, P2W_BRIDGE_SOCKET: path });
  const pi = new FakePi();
  bridge(pi);
  pi.emit("session_start", "startup", context("two"));
  await closed;
  // Only the hello went out: the queued session_start was dropped.
  assert.equal(received.join("").trim().split("\n").length, 1);
  assert.match(received[0] ?? "", /"type":"hello"/);
  channel.close();
  rmSync(dir, { recursive: true, force: true });
});
