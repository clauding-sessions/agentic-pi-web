// Runs against the real system pi (P2W_PI_BIN or `pi` on PATH) with a mock
// model; skipped when pi is not installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { RpcClient } from "./client.ts";
import { abort, compact, getCommands, getState, prompt } from "./commands.ts";
import type { RpcEvent } from "./protocol.ts";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "./testing/index.ts";

const PI = process.env.P2W_PI_BIN ?? "pi";
const hasPi = spawnSync(PI, ["--version"], { encoding: "utf8" }).status === 0;
const EXTENSION = new URL("./testing/ask-extension.ts", import.meta.url).pathname;

let llm: MockLlm;
let home: string;

before(async () => {
  if (!hasPi) return;
  // Each reply is long enough to abort mid-stream.
  llm = await startMockLlm({ reply: () => ["Hello", " world", ...Array(20).fill(".")], delayMs: 20 });
  home = mkdtempSync(join(tmpdir(), "p2w-pi-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});

after(async () => {
  if (!hasPi) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

function startPi(): RpcClient {
  return new RpcClient({
    command: PI,
    args: ["--mode", "rpc", "--agent-dir", join(home, "agent"), "--extension", EXTENSION],
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1" },
    requestTimeoutMs: 20_000,
  });
}

function until(client: RpcClient, type: string, seen: RpcEvent[] = []): Promise<RpcEvent> {
  return new Promise((resolve) => {
    const off = client.onEvent((event) => {
      seen.push(event);
      if (event.type === type) {
        off();
        resolve(event);
      }
    });
  });
}

test("real pi: prompt streams text and settles", { skip: !hasPi && "pi not installed" }, async (t) => {
  const client = startPi();
  t.after(() => client.close());
  const events: RpcEvent[] = [];
  const settled = until(client, "agent_settled", events);
  assert.equal(await prompt(client, { message: "hi" }), "started");
  assert.deepEqual(await settled, { type: "agent_settled", aborted: false });
  const text = events
    .filter((e) => e.type === "message_update")
    .map((e) => (e.assistantMessageEvent as { type: string; delta?: string }))
    .filter((u) => u.type === "text_delta")
    .map((u) => u.delta)
    .join("");
  assert.match(text, /^Hello world/);
  assert.equal((await getState(client)).isStreaming, false);
});

test("real pi: abort stops a running prompt", { skip: !hasPi && "pi not installed" }, async (t) => {
  const client = startPi();
  t.after(() => client.close());
  const settled = until(client, "agent_settled");
  const firstDelta = until(client, "message_update");
  await prompt(client, { message: "long" });
  await firstDelta;
  await abort(client);
  assert.deepEqual(await settled, { type: "agent_settled", aborted: true });
});

test("real pi: /compact summarizes the conversation", { skip: !hasPi && "pi not installed" }, async (t) => {
  const client = startPi();
  t.after(() => client.close());
  for (const message of ["remember this", "and this"]) {
    const settled = until(client, "agent_settled");
    await prompt(client, { message });
    await settled;
  }
  const result = (await compact(client)) as { summary?: unknown; tokensBefore?: unknown };
  assert.equal(typeof result.summary, "string");
  assert.equal(typeof result.tokensBefore, "number");
});

test("real pi: extension dialog round trip", { skip: !hasPi && "pi not installed" }, async (t) => {
  const client = startPi();
  t.after(() => client.close());
  const commands = await getCommands(client);
  assert.ok(commands.some((c) => c.name === "p2w-ask"));
  const notified = new Promise<string>((resolve) =>
    client.onUiRequest((request) => {
      if (request.method === "select") void client.respondUi(request.id, { value: "Beta" });
      if (request.method === "notify") resolve(String(request.message));
    }),
  );
  assert.equal(await prompt(client, { message: "/p2w-ask" }), "handled");
  assert.equal(await notified, "picked Beta");
});
