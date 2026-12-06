// T12.5 without pi: which PC and folder a task names, what the model reads,
// and which sessions get `remote_task`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ProcessError, type ProcessManager, type SessionProcess } from "@pi2web/server";
import type { RemoteConnections } from "./connections.ts";
import { RemoteDelegation } from "./delegation.ts";
import { DelegationStore } from "../models/delegation-store.ts";
import { DelegationReports } from "./delegation-reports.ts";
import { toolAnswer } from "./task-answer.ts";
import { RemoteTaskTool } from "./task-tool.ts";

const BOX = "d-aaaaaaaaaaaa";
const LAB = "d-bbbbbbbbbbbb";
const TWIN = "d-cccccccccccc";

function delegation(options: { online?: Record<string, boolean>; folders?: Record<string, string[]>; devices?: { id: string; name: string }[]; open?: ProcessManager["open"] } = {}) {
  const online = options.online ?? { [BOX]: true, [LAB]: true };
  const folders = options.folders ?? { [BOX]: ["/srv/project"], [LAB]: ["/home/lab/a", "/home/lab/b"] };
  const connections = { online: (id: string) => online[id] === true, control: (id: string) => ({ status: { folders: folders[id] ?? [] } }) } as unknown as RemoteConnections;
  const processes = { open: options.open ?? (() => Promise.reject(new ProcessError("Build box is not connected.", 503))) } as unknown as ProcessManager;
  const devices = options.devices ?? [{ id: BOX, name: "Build box" }, { id: LAB, name: "Lab" }];
  return new RemoteDelegation({ connections, processes, devices: () => devices });
}

function taskDeps() {
  const store = new DelegationStore("/nonexistent-remote-state");
  const reports = new DelegationReports({ processes: {} as ProcessManager, store, log: { info() {}, warn() {}, error() {} }, online: () => false });
  return { store, reports };
}

test("a task names its PC by name or id and one of its folders; refusals say what there is", () => {
  const tasks = delegation();
  assert.deepEqual(tasks.target("build BOX", undefined), { pc: { id: BOX, name: "Build box", online: true, folders: ["/srv/project"] }, folder: "/srv/project" });
  assert.equal((tasks.target(BOX, "/srv/project/app/") as { folder: string }).folder, "/srv/project/app");
  assert.deepEqual(tasks.target("Nope", undefined), { error: "No paired PC is named Nope. Paired PCs: Build box, Lab." });
  assert.deepEqual(tasks.target("Lab", undefined), { error: "Lab has more than one allowed folder; name the folder. Its folders: /home/lab/a, /home/lab/b." });
  assert.deepEqual(tasks.target("Lab", "/home/lab/ab"), { error: "/home/lab/ab is not one of Lab's allowed folders. Its folders: /home/lab/a, /home/lab/b." });
  assert.equal((tasks.target("Lab", "/home/lab/b") as { folder: string }).folder, "/home/lab/b");

  const away = delegation({ online: { [BOX]: false } });
  assert.deepEqual(away.target("Build box", undefined), { error: "Build box is not connected, so the task was not started. Try again once it is back." });
  const twins = delegation({ devices: [{ id: BOX, name: "Box" }, { id: TWIN, name: "box" }], folders: { [BOX]: ["/a"], [TWIN]: ["/b"] }, online: { [BOX]: true, [TWIN]: true } });
  assert.match((twins.target("Box", undefined) as { error: string }).error, /^More than one PC is named Box; use its id\./);
  assert.equal((twins.target(TWIN, undefined) as { folder: string }).folder, "/b");
  assert.deepEqual(delegation({ devices: [] }).target("Box", undefined), { error: "No paired PC is named Box. No remote PC is paired." });
});

test("a refused start comes back as a failed task with the process manager's reason", async () => {
  const opened: unknown[] = [];
  const tasks = delegation({ open: (target) => (opened.push(target), Promise.reject(new ProcessError("Build box is not connected.", 503))) });
  assert.deepEqual(await tasks.run({ pc: "Build box", prompt: "Build" }), { pc: "Build box", folder: "/srv/project", status: "failed", error: "Build box is not connected." });
  assert.deepEqual(opened, [{ cwd: `/@remote/${BOX}/srv/project` }]);
  assert.deepEqual(await tasks.run({ pc: "Nope", prompt: "Build" }), { status: "failed", pc: "Nope", error: "No paired PC is named Nope. Paired PCs: Build box, Lab." });
  const stopped = new AbortController();
  stopped.abort();
  assert.equal((await tasks.run({ pc: "Build box", prompt: "Build" }, stopped.signal)).status, "aborted");
  assert.equal(opened.length, 1, "a stopped task starts nothing");
});

test("the model reads the PC, the session and the answer; the page gets the session to open", () => {
  const done = toolAnswer({ status: "completed", pc: "Build box", folder: "/srv/project", sessionId: `remote.${BOX}.s1`, result: "All green." }, "Run the tests");
  assert.equal(done.text, `Remote task on Build box (/srv/project) completed. Session ID: remote.${BOX}.s1.\n\nAll green.`);
  assert.deepEqual(done.details, { kind: "pi2web-remote-task", sessionId: `remote.${BOX}.s1`, pc: "Build box", folder: "/srv/project", description: "Run the tests", status: "completed" });
  assert.equal(done.isError, undefined);
  const stopped = toolAnswer({ status: "aborted", pc: "Build box", folder: "/srv/project", sessionId: `remote.${BOX}.s1`, error: "Build box is not connected; the stop reaches it when it reconnects." }, "x");
  assert.equal(stopped.text, `Remote task on Build box (/srv/project) was stopped. Session ID: remote.${BOX}.s1. Build box is not connected; the stop reaches it when it reconnects.`);
  const failed = toolAnswer({ status: "failed", pc: "Nope", error: "No paired PC is named Nope." }, "x");
  assert.equal(failed.text, "Remote task on Nope failed: No paired PC is named Nope.");
  assert.equal(failed.isError, true);
  assert.equal(failed.details, undefined);
});

test("remote_task is for this machine's own sessions, with the mode on and a PC paired", async () => {
  let enabled = true;
  const audit: string[] = [];
  const tool = new RemoteTaskTool({ ...taskDeps(), delegation: delegation(), enabled: () => enabled, audit: (event) => audit.push(event) });
  const proc = (fields: Partial<SessionProcess>) => ({ sessionId: "s", relation: undefined, remote: undefined, ...fields }) as SessionProcess;
  const own = tool.config(proc({}));
  assert.equal(own.enabled, true);
  assert.match(own.description, /- Build box: \/srv\/project\n- Lab: \/home\/lab\/a, \/home\/lab\/b$/);
  for (const other of [proc({ relation: "subagent" }), proc({ relation: "side" }), proc({ relation: "workflow" }), proc({ sessionId: "control" }), proc({ remote: { deviceId: BOX, deviceName: "Build box", connected: true, rights: undefined } })]) {
    assert.equal(tool.config(other).enabled, false);
  }
  enabled = false;
  assert.equal(tool.config(proc({})).enabled, false);
  assert.deepEqual(await tool.call(proc({}), { toolCallId: "t1", params: { pc: "Build box", prompt: "x", description: "x" } }), { text: "Orchestrator mode is off.", isError: true });
  enabled = true;
  assert.match((await tool.call(proc({}), { toolCallId: "t1", params: { pc: "Build box" } })).text, /^Invalid remote_task arguments: prompt/);
  await assert.rejects(tool.call(proc({}), { params: {} }), /Invalid remote_task call/);
  assert.deepEqual(audit, []);
  assert.equal(new RemoteTaskTool({ ...taskDeps(), delegation: delegation({ devices: [] }), enabled: () => true, audit: () => {} }).config(proc({})).enabled, false);
});
