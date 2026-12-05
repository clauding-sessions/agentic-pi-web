import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { TLSSocket } from "node:tls";
import { BridgeError } from "@pi2web/bridge/channel";
import { CHANNELS, LIMITS } from "@pi2web/remote-protocol";
import { FramedSocket } from "@pi2web/remote-tls";
import { ChannelRefused, type OpenedChannel } from "./channel.ts";
import { ModelCalls } from "./model-calls.ts";

/** A connected pair of framed sockets: the runner's end and the orchestrator's. */
async function framedPair(t: TestContext): Promise<{ runner: FramedSocket; orchestrator: FramedSocket }> {
  const dir = mkdtempSync(join(tmpdir(), "p2w-mc-"));
  const path = join(dir, "s");
  const server = createServer();
  const accepted = new Promise<Socket>((resolve) => server.once("connection", resolve));
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const raw = connect(path);
  const other = await accepted;
  t.after(() => {
    raw.destroy();
    other.destroy();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    runner: new FramedSocket(raw as unknown as TLSSocket, CHANNELS.model.maxFrameBytes),
    orchestrator: new FramedSocket(other as unknown as TLSSocket, CHANNELS.model.maxFrameBytes),
  };
}

const message = (stopReason: string) => ({ role: "assistant", content: [], api: "x", provider: "mock", model: "mock-1", stopReason });

interface Setup {
  calls: ModelCalls;
  connect(): void;
  received: unknown[];
  orchestrators: FramedSocket[];
  events: unknown[];
}

function setup(t: TestContext, refuse?: ChannelRefused): Setup {
  let online = false;
  const waiting = new Set<() => void>();
  const received: unknown[] = [];
  const orchestrators: FramedSocket[] = [];
  const events: unknown[] = [];
  const calls = new ModelCalls({
    open: async (): Promise<OpenedChannel> => {
      if (refuse) throw refuse;
      const { runner, orchestrator } = await framedPair(t);
      orchestrators.push(orchestrator);
      void (async () => {
        for (let text = await orchestrator.next(5_000); text !== null; text = await orchestrator.next(5_000).catch(() => null)) received.push(JSON.parse(text));
      })();
      return { framed: runner, welcome: { type: "welcome", kind: "model", minor: 3 }, pin: "p" };
    },
    connected: (signal) =>
      online
        ? Promise.resolve()
        : new Promise((resolve, reject) => {
            waiting.add(resolve);
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          }),
  });
  t.after(() => calls.close());
  return {
    calls,
    received,
    orchestrators,
    events,
    connect: () => {
      online = true;
      for (const resolve of waiting) resolve();
    },
  };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check());
};

test("a call waits for the connection, sends the whole request and forwards events to the last", async (t) => {
  const s = setup(t);
  const session = s.calls.session({ event: (id, event) => (s.events.push({ id, event }), true) });
  session.context({ id: "m1", part: '[{"role":"user","content":"h' });
  session.context({ id: "m1", part: 'i"}]' });
  const done = session.call({ id: "m1", provider: "mock", modelId: "mock-1", options: { reasoning: "low" } });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.orchestrators.length, 0, "no channel before the connection");
  s.connect();
  await until(() => s.received.length === 1);
  assert.deepEqual(s.received[0], { type: "call", provider: "mock", modelId: "mock-1", options: { reasoning: "low" }, context: { messages: [{ role: "user", content: "hi" }] } });
  const orchestrator = s.orchestrators[0]!;
  orchestrator.send({ type: "event", event: { type: "start", message: message("pending") } });
  orchestrator.send({ type: "event", event: { type: "done", reason: "stop", message: message("stop") } });
  await done;
  assert.deepEqual(s.events.map((e) => (e as { event: { type: string } }).event.type), ["start", "done"]);
});

test("a channel that drops mid-response ends the call as a lost connection", async (t) => {
  const s = setup(t);
  s.connect();
  const session = s.calls.session({ event: () => true });
  const done = session.call({ id: "m1", provider: "mock", modelId: "mock-1", options: {} });
  await until(() => s.received.length === 1);
  s.orchestrators[0]!.socket.destroy();
  await assert.rejects(done, (error: unknown) => error instanceof BridgeError && error.code === "lost" && /Connection lost/.test(error.message));
});

test("cancel tells the orchestrator, which ends the response", async (t) => {
  const s = setup(t);
  s.connect();
  const session = s.calls.session({ event: () => true });
  const done = session.call({ id: "m1", provider: "mock", modelId: "mock-1", options: {} });
  await until(() => s.received.length === 1);
  session.cancel({ id: "m1" });
  await until(() => s.received.length === 2);
  assert.deepEqual(s.received[1], { type: "cancel" });
  s.orchestrators[0]!.send({ type: "event", event: { type: "error", reason: "aborted", message: message("aborted") } });
  await done;
});

test("a refusal from the orchestrator is the answer; requests are checked", async (t) => {
  const s = setup(t, new ChannelRefused("not_allowed", "This PC uses its own logins."));
  s.connect();
  const session = s.calls.session({ event: () => true });
  await assert.rejects(session.call({ id: "m1", provider: "mock", modelId: "mock-1", options: {} }), /own logins/);
  await assert.rejects(session.call({ id: "m2", provider: "mock", modelId: "mock-1", options: { apiKey: "sk" } }), /Invalid model request/);
  assert.throws(() => session.context({ id: "../x", part: "" }), /Invalid model request/);
  for (let i = 0; i < 8; i++) session.context({ id: `c${i}`, part: "[" });
  assert.throws(() => session.context({ id: "c8", part: "[" }), /Too many/);
});

test("a call that waits for the connection can be stopped", async (t) => {
  const s = setup(t);
  const session = s.calls.session({ event: () => true });
  const done = session.call({ id: "m1", provider: "mock", modelId: "mock-1", options: {} });
  await new Promise((r) => setTimeout(r, 20));
  session.cancel({ id: "m1" });
  await assert.rejects(done, /aborted/);
  assert.equal(s.orchestrators.length, 0);
});

test("at most LIMITS.modelCalls channels are open; the next call waits for a free one", async (t) => {
  const s = setup(t);
  s.connect();
  const session = s.calls.session({ event: () => true });
  const calls = Array.from({ length: LIMITS.modelCalls + 1 }, (_, i) => session.call({ id: `m${i}`, provider: "mock", modelId: "mock-1", options: {} }));
  await until(() => s.orchestrators.length === LIMITS.modelCalls);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.orchestrators.length, LIMITS.modelCalls);
  s.orchestrators[0]!.send({ type: "event", event: { type: "done", reason: "stop", message: message("stop") } });
  await until(() => s.orchestrators.length === LIMITS.modelCalls + 1);
  for (const orchestrator of s.orchestrators.slice(1)) orchestrator.send({ type: "event", event: { type: "done", reason: "stop", message: message("stop") } });
  await Promise.all(calls);
});
