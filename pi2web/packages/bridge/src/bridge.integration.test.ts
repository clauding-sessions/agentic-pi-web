// The bridge inside the real system pi (P2W_PI_BIN or `pi` on PATH), talking
// to a BridgeHost; skipped when pi is not installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { RpcClient, getState } from "@pi2web/pi-rpc";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { BridgeHost, type BridgeChannel } from "./host.ts";

const PI = process.env.P2W_PI_BIN ?? "pi";
const hasPi = spawnSync(PI, ["--version"], { encoding: "utf8" }).status === 0;
const skip = !hasPi && "pi not installed";

let llm: MockLlm;
let home: string;
let host: BridgeHost;

before(async () => {
  if (!hasPi) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-bridge-pi-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
  host = await BridgeHost.listen();
});

after(async () => {
  if (!hasPi) return;
  await host.close();
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

function startPi(channel: BridgeChannel): RpcClient {
  return new RpcClient({
    command: PI,
    args: ["--mode", "rpc", "--agent-dir", join(home, "agent"), ...channel.args],
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1", ...channel.env },
    requestTimeoutMs: 20_000,
  });
}

function nextSessionStart(channel: BridgeChannel): Promise<{ reason: string; sessionId: string }> {
  return new Promise((resolve) => {
    const off = channel.onNotify((method, params) => {
      if (method !== "session_start") return;
      off();
      resolve(params as { reason: string; sessionId: string });
    });
  });
}

test("real pi: the bridge connects, answers calls and reports its session", { skip }, async (t) => {
  const channel = host.open();
  t.after(() => channel.close());
  const started = nextSessionStart(channel);
  const client = startPi(channel);
  t.after(() => client.close());

  const state = await getState(client);
  const first = await started;
  assert.equal(first.reason, "startup");
  assert.equal(first.sessionId, state.sessionId);
  assert.equal(channel.state, "connected");

  assert.deepEqual(await channel.call("ping"), { version: 1, pid: client.pid });
  const prompt = await channel.call("system_prompt");
  assert.equal(typeof prompt, "string");
  assert.match(prompt as string, /\S/);
  assert.deepEqual(await channel.call("session"), { sessionId: state.sessionId, sessionFile: state.sessionFile ?? null, cwd: home });
  await assert.rejects(channel.call("no_such_method"), /Unknown bridge method/);
});

test("real pi: commands the agent runs never see the channel secret", { skip }, async (t) => {
  const channel = host.open();
  t.after(() => channel.close());
  const client = startPi(channel);
  t.after(() => client.close());
  await getState(client);
  const result = (await client.request({ type: "bash", command: "env" })) as { output: string };
  assert.match(result.output, /PI_OFFLINE=1/);
  assert.doesNotMatch(result.output, /P2W_BRIDGE/);
  assert.equal(await channel.call("system_prompt").then((p) => typeof p), "string");
});

test("real pi: a replaced session runtime connects again", { skip }, async (t) => {
  const channel = host.open();
  t.after(() => channel.close());
  const startup = nextSessionStart(channel);
  const client = startPi(channel);
  t.after(() => client.close());
  const before = await startup;

  const replaced = nextSessionStart(channel);
  await client.request({ type: "new_session" });
  const next = await replaced;
  assert.equal(next.reason, "new");
  assert.notEqual(next.sessionId, before.sessionId);
  const session = (await channel.call("session")) as { sessionId: string };
  assert.equal(session.sessionId, next.sessionId);
});

test("real pi: a closed channel's secret no longer opens it", { skip }, async (t) => {
  const channel = host.open();
  const client = startPi(channel);
  t.after(() => client.close());
  await nextSessionStart(channel);
  channel.close();
  assert.equal(channel.state, "closed");
  await assert.rejects(channel.call("ping", undefined, { timeoutMs: 200 }), /not connected/);

  // Someone replays the secret: refused like any stranger.
  const refusedBefore = host.status().refused;
  const socket = connect(host.socketPath);
  socket.write(`${JSON.stringify({ type: "hello", version: 1, channel: channel.id, token: channel.env.P2W_BRIDGE_TOKEN })}\n`);
  const reply = await new Promise<string>((resolve) => {
    let data = "";
    socket.on("data", (chunk) => (data += chunk));
    socket.on("close", () => resolve(data));
  });
  assert.equal(reply, "");
  assert.equal(host.status().refused, refusedBefore + 1);
});
