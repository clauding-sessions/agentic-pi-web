import assert from "node:assert/strict";
import { test } from "node:test";
import { RpcClient, type RpcClientOptions } from "@pi2web/pi-rpc";
import { FAKE_PI } from "@pi2web/pi-rpc/testing";
import { ProcessManager } from "./processes.ts";
import { PoolWaitTimeout } from "./process-pool.ts";

const fakeClient = (o: RpcClientOptions) => new RpcClient({ ...o, command: process.execPath, args: [FAKE_PI, ...o.args] });

function manager(maxProcesses: number) {
  return new ProcessManager({ piPath: "/usr/bin/pi", env: { PATH: process.env.PATH }, idleTimeoutMs: 0, maxProcesses, log: { warn() {} }, shutdownGraceMs: 500, createClient: fakeClient });
}

const agent = (id: string, until = Date.now() + 5_000, signal?: AbortSignal) => ({ cwd: "/tmp", sessionId: id, sessionFile: `/x/${id}.jsonl`, pool: { until, ...(signal ? { signal } : {}) } });

test("workflow agents have a limit of their own: an idle agent makes room, a busy one is waited for until the deadline", async (t) => {
  const m = manager(1);
  t.after(() => m.closeAll());
  m.workflowPool.setLimit(() => 1);
  await m.open(agent("idle"));
  // The chats' limit (1) does not count the agent: a chat still starts, and the agent keeps running.
  await m.open({ cwd: "/tmp", sessionId: "chat" });
  assert.ok(m.get("idle"));

  // An idle agent (kept open after its run) gives its place to the next start.
  const busy = await m.open(agent("busy"));
  assert.equal(m.get("idle"), undefined);
  await busy.client.request({ type: "hold" });

  // A busy one is waited for.
  const waiting = m.open(agent("next"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(m.get("next"), undefined, "the start waits");
  await m.close("busy");
  assert.equal((await waiting).sessionId, "next", "a stopped agent's place goes to the waiting start");
  await m.get("next")?.client.request({ type: "hold" });

  await assert.rejects(m.open(agent("late", Date.now() + 200)), PoolWaitTimeout);
  const cancel = new AbortController();
  const canceled = m.open(agent("canceled", Date.now() + 5_000, cancel.signal));
  cancel.abort();
  await assert.rejects(canceled, /canceled/);
  assert.equal(m.workflowPool.size, 1);

  // A raised limit lets a waiting start through without a release.
  const raised = m.open(agent("raised"));
  m.workflowPool.setLimit(() => 2);
  assert.equal((await raised).sessionId, "raised");
});
