/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Acceptance of T7.1: the bridge extension in the real system pi (mock model)
// and the server talk both ways over the channel: requests, events, the
// system prompt the chat's info panel shows, Pi Web's liveness registry for
// the idle stop. The secret never reaches a
// command pi runs, it dies with its process, and pi without Pi2Web runs the
// bridge as a no-op.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { BRIDGE_EXTENSION, BridgeHost } from "@pi2web/bridge";
import { RpcClient } from "@pi2web/pi-rpc";
import { ProcessManager } from "@pi2web/server";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip, systemPi } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;
let bridge: BridgeHost;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["Sure"] });
  home = mkdtempSync(join(tmpdir(), "p2w-bridge-real-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
  bridge = await BridgeHost.start({ warn() {} });
});
after(async () => {
  if (skip) return;
  await bridge.close();
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async <R = Record<string, any>>(res: Response | Promise<Response>) => (await res).json() as Promise<R>;

test("real pi: the bridge connects, answers, reports its session and gives the system prompt", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"), { bridge });
  const { sessionId } = await json(call("/api/agent/new", { cwd: home, type: "ensure_session" }));
  const proc = processes.get(sessionId);
  assert.ok(proc?.bridge);
  assert.equal(await proc.bridge.waitConnected(10_000), true);
  assert.deepEqual(await proc.bridge.request("ping"), { pong: true });

  const state = (await json(call(`/api/agent/${sessionId}`))).state;
  assert.match(state.systemPrompt, /^You are a coding assistant/);
  assert.equal("systemPrompt" in (await json(call(`/api/agent/${sessionId}?systemPrompt=0`))).state, false);

  // pi reconnects its bridge when it replaces the session (clone): same process, same secret.
  const events: [string, any][] = [];
  proc.bridge.onEvent((name, data) => events.push([name, data]));
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "hello" });
  for (let i = 0; i < 200 && (proc.running || !(await json(call(`/api/sessions/${sessionId}`))).leafId); i++) await new Promise((r) => setTimeout(r, 50));
  const leafId = (await json(call(`/api/sessions/${sessionId}`))).leafId;
  const cloned = await json(call(`/api/agent/${sessionId}`, { type: "clone", leafId }));
  const cloneId = cloned.data.newSessionId;
  assert.equal(processes.get(cloneId), proc);
  assert.equal(await proc.bridge.waitConnected(10_000), true);
  assert.deepEqual(events.map(([name, data]) => [name, data.reason, data.sessionId]), [["session_start", "fork", cloneId]]);
  assert.match((await json(call(`/api/agent/${cloneId}`))).state.systemPrompt, /^You are a coding assistant/);

  // Once pi is gone, its secret is too.
  const link = proc.bridge;
  await processes.close(cloneId);
  assert.equal(link.connected, false);
  await assert.rejects(link.request("ping"), /not connected/);
});

test("real pi: commands pi runs never see the bridge's socket or secret", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [...MODULES], home, join(home, "agent"), { bridge });
  const { sessionId } = await json(call("/api/agent/new", { cwd: home, type: "ensure_session" }));
  const answer = await json(call(`/api/agent/${sessionId}`, { type: "bash", command: "env" }));
  assert.equal(answer.success, true);
  assert.match(answer.data.output, /^HOME=/m);
  assert.doesNotMatch(answer.data.output, /P2W_BRIDGE/);
});

test("real pi: without Pi2Web the bridge extension does nothing", { skip, timeout: 60_000 }, async (t) => {
  const client = new RpcClient({
    command: systemPi ?? "pi",
    args: ["--mode", "rpc", "--no-session", "--agent-dir", join(home, "agent"), "--extension", BRIDGE_EXTENSION],
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1" },
  });
  t.after(() => client.close());
  const state = (await client.request({ type: "get_state" })) as { sessionId?: string };
  assert.equal(typeof state.sessionId, "string");
  const commands = (await client.request({ type: "get_commands" })) as { commands: { source?: string; path?: string }[] };
  assert.equal(commands.commands.some((c) => c.path === BRIDGE_EXTENSION), false, "the bridge adds no command");
  assert.equal(client.stderr, "");
});

test("real pi: an extension's liveness provider keeps its session past the idle stop, as in Pi Web", { skip, timeout: 60_000 }, async (t) => {
  const marker = join(home, "keep-alive");
  const extension = join(home, "keep-alive.ts");
  writeFileSync(
    extension,
    `import { existsSync } from "node:fs";
export default function (pi) {
  pi.on("session_start", (_event, ctx) => {
    const registry = globalThis[Symbol.for("@agegr/pi-web/session-liveness/v1")];
    registry.register({ name: "marker", sessionId: ctx.sessionManager.getSessionId(), isActive: () => existsSync(${JSON.stringify(marker)}) });
  });
}
`,
  );
  writeFileSync(marker, "");
  const processes = new ProcessManager({
    piPath: systemPi,
    baseArgs: ["--agent-dir", join(home, "agent"), "--extension", extension],
    env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1" },
    idleTimeoutMs: 300,
    maxProcesses: 2,
    log: { warn() {} },
    bridge,
  });
  t.after(() => processes.closeAll());
  const proc = await processes.open({ cwd: home });
  assert.equal(await proc.bridge?.waitConnected(10_000), true);
  await new Promise((r) => setTimeout(r, 1_500));
  assert.equal(processes.get(proc.sessionId), proc, "kept while the provider is active");
  unlinkSync(marker);
  for (let i = 0; i < 100 && processes.get(proc.sessionId); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(processes.get(proc.sessionId), undefined, "stopped once it is not");
});
