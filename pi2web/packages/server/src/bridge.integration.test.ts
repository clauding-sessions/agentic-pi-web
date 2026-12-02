// T7.1 acceptance: the bridge extension inside the real system pi, connected
// to the hub through the process manager, answering and reporting.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { writeMockAgentDir, startMockLlm, type MockLlm } from "@pi2web/pi-rpc/testing";
import { BridgeHub } from "./bridge-hub.ts";
import { ProcessManager } from "./processes.ts";
import { skipWithoutPi, systemPi } from "./testing.ts";

let llm: MockLlm;
let home: string;
let hub: BridgeHub;
let processes: ProcessManager;

before(async () => {
  if (skipWithoutPi) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-bridge-it-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
  hub = await BridgeHub.start({ warn() {} });
  processes = new ProcessManager({
    piPath: systemPi,
    bridge: hub,
    env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), PI_OFFLINE: "1" },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log: { warn() {} },
  });
});
after(async () => {
  if (skipWithoutPi) return;
  await processes.closeAll();
  await hub.close();
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

test("real pi: the bridge connects for its own process and answers", { skip: skipWithoutPi }, async () => {
  const sessionId = "5f0c2a9e-0000-4000-8000-0000000000b1";
  const proc = await processes.open({ cwd: home, sessionId });
  assert.ok(proc.bridge, "the process has a bridge slot");
  assert.deepEqual(await proc.bridge.request("ping"), { pong: true });
  assert.equal(proc.bridge.connected, true);
  assert.equal(proc.bridge.session?.sessionId, sessionId);
  assert.equal(proc.bridge.session?.reason, "startup");
  const session = (await proc.bridge.request("session")) as { sessionId: string; cwd: string };
  assert.equal(session.sessionId, sessionId);
  const prompt = await proc.bridge.request("system_prompt");
  assert.equal(typeof prompt, "string");
  assert.match(prompt as string, /pi/);
});

test("real pi: commands pi runs never see the bridge's socket or token", { skip: skipWithoutPi }, async () => {
  const proc = await processes.open({ cwd: home, sessionId: "5f0c2a9e-0000-4000-8000-0000000000b2" });
  await proc.bridge?.request("ping");
  const result = (await proc.client.request({ type: "bash", command: "env" }, { timeoutMs: 10_000 })) as { output: string };
  assert.match(result.output, /PATH=/);
  assert.doesNotMatch(result.output, /P2W_BRIDGE/);
});

test("real pi: a session switch is reported; the token dies with the process", { skip: skipWithoutPi }, async () => {
  const sessionId = "5f0c2a9e-0000-4000-8000-0000000000b3";
  const proc = await processes.open({ cwd: home, sessionId });
  const slot = proc.bridge!;
  await slot.request("ping");
  const switched = new Promise<{ reason: string; sessionId: string }>((resolve) =>
    slot.onNote((event, data) => event === "session" && resolve(data as { reason: string; sessionId: string })),
  );
  await proc.client.request({ type: "new_session" }, { timeoutMs: 10_000 });
  const note = await switched;
  assert.equal(note.reason, "new");
  assert.notEqual(note.sessionId, sessionId);
  // The channel outlived pi's replaced runtime: the new instance answers on it.
  assert.equal(((await slot.request("session")) as { sessionId: string }).sessionId, note.sessionId);

  await processes.close(proc.sessionId);
  assert.equal(slot.connected, false);
  await assert.rejects(slot.request("ping", undefined, { connectWaitMs: 0 }), { message: "The bridge is not connected." });
});

test("real pi: the control process has a bridge too", { skip: skipWithoutPi }, async () => {
  const control = await processes.control();
  assert.deepEqual(await control.bridge?.request("ping"), { pong: true });
});
