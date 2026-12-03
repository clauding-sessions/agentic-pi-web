// The bridge extension inside the real system pi, connected to the hub through
// the process manager (T7.1); skipped when pi is not installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { BRIDGE_EXTENSION_PATH, ENV_SOCKET, ENV_TOKEN } from "@pi2web/bridge";
import { prompt } from "@pi2web/pi-rpc";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { BridgeHub } from "./bridge-hub.ts";
import { resolvePiPath } from "./pi-binary.ts";
import { ProcessManager } from "./processes.ts";

const piPath = resolvePiPath(process.env);
const skip = piPath === undefined || spawnSync(piPath, ["--version"]).status !== 0 ? "pi not installed" : false;
let llm: MockLlm;
let home: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-bridge-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

async function setup(t: { after(fn: () => unknown): void }) {
  const hub = await BridgeHub.start({ warn: () => {} });
  const processes = new ProcessManager({
    piPath,
    baseArgs: ["--agent-dir", join(home, "agent")],
    bridge: { hub, extensionPath: BRIDGE_EXTENSION_PATH },
    env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1" },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log: { warn: () => {} },
  });
  t.after(async () => {
    await processes.closeAll();
    await hub.close();
  });
  return { hub, processes };
}

test("real pi: the bridge is connected when the session has started and answers both ways", { skip }, async (t) => {
  const { processes } = await setup(t);
  const sessionId = "5f0c2a9e-0000-4000-8000-0000000000b1";
  const proc = await processes.open({ cwd: home, sessionId });
  assert.equal(proc.bridge?.connected, true, "connected before pi's first answer");
  assert.deepEqual(await proc.bridge.request("ping", undefined), { pid: proc.client.pid, sessionId });
  const { systemPrompt } = await proc.bridge.request("system_prompt", undefined);
  assert.match(systemPrompt, /\S/);

  const control = await processes.control();
  assert.equal((await control.bridge?.request("ping", undefined))?.pid, control.client.pid);
});

test("real pi: the bridge lists pi's providers with their auth facts", { skip }, async (t) => {
  const { processes } = await setup(t);
  const control = await processes.control();
  const { providers } = await control.bridge!.request("auth_providers", undefined);
  const byId = new Map(providers.map((p) => [p.id, p]));
  assert.equal(byId.get("anthropic")?.name, "Anthropic");
  assert.ok(byId.get("anthropic")?.oauthName && byId.get("anthropic")?.apiKeyLogin);
  assert.equal(byId.get("openai-codex")?.apiKeyLogin, false);
  assert.equal(byId.get("llama.cpp")?.extension, true, "a provider of a built-in extension, unknown to `pi auth`");
  assert.equal(byId.get("anthropic")?.extension, false);
  // The mock model's provider from the test's models.json.
  assert.ok(providers.some((p) => p.modelCount > 0 && p.status.configured));
});

test("real pi: commands the agent runs do not inherit the bridge's secret", { skip }, async (t) => {
  const { processes } = await setup(t);
  const proc = await processes.open({ cwd: home });
  const result = (await proc.client.request({ type: "bash", command: "env" }, { timeoutMs: 20_000 })) as { output: string };
  assert.match(result.output, /PATH=/);
  assert.doesNotMatch(result.output, new RegExp(`${ENV_TOKEN}|${ENV_SOCKET}`));
  assert.equal(proc.bridge?.connected, true);
});

test("real pi: after a clone pi reloads the bridge, which reconnects with the same secret", { skip }, async (t) => {
  const { processes } = await setup(t);
  const proc = await processes.open({ cwd: home });
  const settled = new Promise<void>((resolve) => proc.client.onEvent((e) => e.type === "agent_settled" && resolve()));
  await prompt(proc.client, { message: "hello" });
  await settled;
  const reconnected = new Promise<void>((resolve) => proc.bridge?.onConnect(resolve));
  const before = await proc.bridge!.request("ping", undefined);
  await proc.client.request({ type: "clone" }, { timeoutMs: 20_000 });
  await reconnected;
  const after = await proc.bridge!.request("ping", undefined);
  assert.equal(after.pid, before.pid);
  assert.notEqual(after.sessionId, before.sessionId, "the new load sees the copy");
});

test("real pi: a stopped process's secret no longer opens the channel", { skip }, async (t) => {
  const { processes } = await setup(t);
  const proc = await processes.open({ cwd: home });
  const link = proc.bridge!;
  await processes.close(proc.sessionId);
  await proc.client.exited;
  assert.equal(link.connected, false);
  await assert.rejects(link.request("ping", undefined), /not connected/);
});
