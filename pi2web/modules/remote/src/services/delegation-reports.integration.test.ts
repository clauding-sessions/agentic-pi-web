// T12.5/1 and T12.5/5 (skipped without pi): a `remote_task` run that outlives
// its call (background mode, a wait that ran out) reports to the session that
// delegated it; a run still open when the orchestrator stopped is followed
// again after its start and reports the same way.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { ProcessManager, type SessionProcess } from "@pi2web/server";
import { skipWithoutPi } from "@pi2web/server/testing";
import { remoteSessionId } from "@pi2web/shared/remote-ids";
import { REMOTE_TASK_NOTIFICATION_TYPE } from "@pi2web/shared/remote-task";
import { DelegationStore } from "../models/delegation-store.ts";
import { RemoteDelegation } from "./delegation.ts";
import { DelegationReports } from "./delegation-reports.ts";
import { RemoteReads } from "./remote-reads.ts";
import { frames, quiet, remoteRig, waitFor, type RemoteRig } from "./runner.test-support.ts";
import { RemoteSessions } from "./session-host.ts";
import { RemoteTaskTool } from "./task-tool.ts";

const log = { ...quiet, error() {} };

/** The orchestrator's side over the rig, with a delegating session whose bridge keeps what it is sent. */
function orchestrator(rig: RemoteRig) {
  const devices = () => [{ id: rig.deviceId, name: "Build box" }];
  const manager = new ProcessManager({ piPath: undefined, env: {}, idleTimeoutMs: 0, maxProcesses: 4, log });
  const reports: { method: string; params: { customType?: string; content?: string; details?: Record<string, unknown> } }[] = [];
  const parent = {
    sessionId: "parent-1",
    cwd: rig.root,
    sessionFile: join(rig.root, "parent.jsonl"),
    relation: undefined,
    remote: undefined,
    bridge: { waitConnected: async () => true, request: async (method: string, params: (typeof reports)[number]["params"]) => (reports.push({ method, params }), {}) },
  } as unknown as SessionProcess;
  const processes = new Proxy(manager, { get: (target, key) => (key === "get" ? (id: string) => (id === parent.sessionId ? parent : target.get(id)) : Reflect.get(target, key, target)) });
  const host = new RemoteSessions({ connections: rig.connections, processes, reads: new RemoteReads(rig.connections, devices), deviceName: () => "Build box" });
  manager.setRemoteHost(host);
  const store = new DelegationStore(join(rig.root, "orchestrator"));
  const late = new DelegationReports({ processes, store, log, online: (id) => rig.connections.online(id) });
  const delegation = new RemoteDelegation({ connections: rig.connections, processes, devices });
  const tool = new RemoteTaskTool({ delegation, store, reports: late, enabled: () => true, audit: () => {} });
  const reported = () => reports.filter((r) => r.params.customType === REMOTE_TASK_NOTIFICATION_TYPE);
  return { manager, parent, store, late, tool, reported, close: () => (late.close(), manager.closeAll()) };
}

test("a background run and one whose wait ran out report to the delegating session when they end", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig({ llm: { reply: () => ["Built", " and", " tested", "."], delayMs: 150 } });
  t.after(() => rig.close());
  const o = orchestrator(rig);
  t.after(() => o.close());

  const background = await o.tool.call(o.parent, { toolCallId: "c1", params: { pc: "Build box", prompt: "Build it", description: "Build", run_in_background: true } });
  assert.match(background.text, /^Remote task started on Build box \(.+\) in background\. Session ID: remote\.d-[\w-]{12}\.[\w-]+\./);
  assert.equal((background.details as { status?: string }).status, "running");
  assert.equal(o.store.list().length, 1, "the open run is written down");
  const first = await waitFor(() => o.reported()[0], 30_000, "the background run's report");
  assert.match(first.params.content ?? "", /not a message from the user[\s\S]*Remote task on Build box \(.+\) completed\. Session ID: remote\.[\s\S]*Built and tested\./);
  assert.equal(first.params.details?.status, "completed");
  await waitFor(() => o.store.list().length === 0, 5_000, "the run struck off");

  const waited = await o.tool.call(o.parent, { toolCallId: "c2", params: { pc: "Build box", prompt: "Test it", description: "Test", wait_timeout: 0.2 } });
  assert.match(waited.text, /^Wait budget exhausted \(1 seconds\); the remote task on Build box .* is still running\./);
  await waitFor(() => o.reported()[1], 30_000, "the report after the wait ran out");
  assert.ok(o.reported().every((r) => r.method === "subagent.report"));

  const now = await o.tool.call(o.parent, { toolCallId: "c3", params: { pc: "Build box", prompt: "Once more", description: "Again" } });
  assert.match(now.text, /completed\. Session ID: .*\n\nBuilt and tested\./, "a foreground call within its wait answers itself");
  assert.equal(o.reported().length, 2);
  assert.equal(o.store.list().length, 0);
});

test("runs left open by a restart are followed again: one that ended meanwhile and one still going both report", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig({ llm: { reply: (request) => (JSON.stringify(request).includes("Slow") ? ["Slow", " work", " done", "."] : ["Quick work done."]), delayMs: 300 } });
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  const run = async (message: string, settle: boolean) => {
    const { sessionId } = await control.request("session.start", { cwd: rig.project }, 30_000);
    const stream = rig.connections.session(rig.deviceId, sessionId);
    await waitFor(() => stream.connected, 10_000, "the session channel");
    stream.send({ type: "prompt", id: "p", message });
    if (settle) await waitFor(() => frames(stream.records).some((f) => f.type === "agent_settled"), 30_000, "the run");
    else await waitFor(() => frames(stream.records).some((f) => f.type === "message_update"), 30_000, "the run's start");
    return remoteSessionId(rig.deviceId, sessionId) ?? assert.fail("a remote id");
  };
  const ended = await run("Quick task", true);
  const going = await run("Slow task", false);
  // What the orchestrator wrote down before it stopped; its processes are gone.
  const o = orchestrator(rig);
  t.after(() => o.close());
  for (const [sessionId, description] of [[ended, "Quick"], [going, "Slow"]] as const) {
    o.store.add({ sessionId, parentSessionId: o.parent.sessionId, parentFile: o.parent.sessionFile ?? "", parentCwd: o.parent.cwd, pc: "Build box", folder: rig.project, description, startedAt: new Date().toISOString() });
  }

  o.late.recover();
  await waitFor(() => o.reported().length === 2, 30_000, "both reports");
  const text = o.reported().map((r) => r.params.content ?? "").join("\n---\n");
  assert.match(text, new RegExp(`completed\\. Session ID: ${ended.replaceAll(".", "\\.")}\\.\\n\\nQuick work done\\.`));
  assert.match(text, new RegExp(`completed\\. Session ID: ${going.replaceAll(".", "\\.")}\\.\\n\\nSlow work done\\.`));
  assert.deepEqual(o.store.list(), []);
});
