// The bridge channel against the real system pi: the process manager starts pi
// with the bridge extension and its token, and the server talks to it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { BridgeHost, type BridgeEvent } from "@pi2web/bridge";
import { prompt } from "@pi2web/pi-rpc";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { ProcessManager } from "./processes.ts";
import { skipWithoutPi as skip, systemPi } from "./testing.ts";

let llm: MockLlm;
let home: string;
let bridge: BridgeHost;
const warnings: string[] = [];

before(async () => {
  if (skip) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-bridge-pi-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
  bridge = await BridgeHost.listen({ log: { warn: (m) => warnings.push(m) } });
});
after(async () => {
  if (skip) return;
  await bridge.close();
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

function manager(): ProcessManager {
  return new ProcessManager({
    piPath: systemPi,
    bridge,
    baseArgs: ["--agent-dir", join(home, "agent")],
    env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1" },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log: { warn: (m) => warnings.push(m) },
  });
}

/** The system prompt in the mock model's last request (OpenAI format). */
function lastSystemPrompt(): string {
  const body = llm.requests.at(-1) as { messages: { role: string; content: string | { text: string }[] }[] };
  const message = body.messages.find((m) => m.role === "system" || m.role === "developer");
  assert.ok(message, "pi sent a system prompt");
  return typeof message.content === "string" ? message.content : message.content.map((c) => c.text).join("");
}

test("real pi: the bridge connects, answers with pi's system prompt and follows session changes", { skip, timeout: 60_000 }, async () => {
  const m = manager();
  try {
    const sessionId = "5f0c2a9e-0000-4000-8000-0000000000b1";
    const proc = await m.open({ cwd: home, sessionId });
    assert.ok(proc.bridge);
    assert.deepEqual(await proc.bridge.request("ping", {}), { sessionId });
    assert.equal(m.status()[0]?.bridge, "connected");
    assert.deepEqual(proc.bridge.session, { reason: "startup", sessionId, sessionFile: proc.sessionFile ?? null, cwd: home });

    const settled = new Promise<void>((resolve) => proc.client.onEvent((e) => e.type === "agent_settled" && resolve()));
    await prompt(proc.client, { message: "hello" });
    await settled;
    const { systemPrompt } = await proc.bridge.request("systemPrompt", {});
    assert.ok(systemPrompt.length > 100);
    assert.equal(systemPrompt, lastSystemPrompt(), "the prompt pi sends to the model");

    // Commands the agent runs never see the token.
    const env = (await proc.client.request({ type: "bash", command: "env | grep -c '^P2W_' || true" })) as { output: string };
    assert.equal(env.output.trim(), "0");

    // pi replaces the session runtime in the same process: the bridge stays connected and reports it.
    const switched = new Promise<BridgeEvent>((resolve) => proc.bridge?.onEvent(resolve));
    await proc.client.request({ type: "new_session" });
    const event = await switched;
    assert.equal(event.data.reason, "new");
    assert.notEqual(event.data.sessionId, sessionId);
    assert.deepEqual(await proc.bridge.request("ping", {}), { sessionId: event.data.sessionId });

    await m.close(sessionId);
    await proc.client.exited;
    assert.equal(proc.bridge.state, "closed");
    await assert.rejects(proc.bridge.request("ping", {}), /closed/);
  } finally {
    await m.closeAll();
  }
  assert.deepEqual(warnings, []);
});

test("real pi: the control process has a bridge too", { skip, timeout: 60_000 }, async () => {
  const m = manager();
  try {
    const control = await m.control();
    const { sessionId } = await (control.bridge?.request("ping", {}) ?? Promise.reject(new Error("no bridge")));
    assert.ok(sessionId, "pi runs an in-memory session");
  } finally {
    await m.closeAll();
  }
});
