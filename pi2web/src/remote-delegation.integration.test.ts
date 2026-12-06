/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and pi's records by path */
// T12.5 acceptance: a session of the orchestrator delegates a task to a paired
// runner with `remote_task` and gets the result, also when the connection
// drops in the middle of the remote run: the run ends on the PC, the
// delegating session keeps waiting, and the answer arrives after the
// reconnect. Stopping the delegating session while the PC is away answers at
// once; the stop reaches the PC after its reconnect and ends the run there.
// Both sides run the real system pi against one mock model.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { SessionProcess } from "@pi2web/server";
import { skipWithoutPi as skip } from "@pi2web/server/testing";
import { events, json, remotePcApp, until } from "./remote.test-support.ts";

const PIECES = Array.from({ length: 12 }, (_, i) => `part${i + 1} `);
const LONG = Array.from({ length: 80 }, (_, i) => `long${i + 1} `);

const lastOf = (request: any) => (request?.messages ?? []).at(-1) ?? {};
const textOf = (message: any): string => (typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? ""));

/** The orchestrator's session asks for a delegation; the PC's session gets the task; the tool's result ends the first one. */
function reply(request: unknown) {
  const last = lastOf(request);
  if (last.role === "tool") return ["Delegation done."];
  const text = textOf(last);
  if (text.includes("Delegate the parts")) return { toolCalls: [{ name: "remote_task", arguments: { pc: "Build box", prompt: "Write the parts.", description: "Parts" } }] };
  if (text.includes("Delegate the long task")) return { toolCalls: [{ name: "remote_task", arguments: { pc: "build box", prompt: "Write the long parts.", description: "Long" } }] };
  if (text.includes("Write the long parts")) return LONG;
  if (text.includes("Check the build")) return ["Build checked."];
  if (text.includes("Write the parts")) return PIECES;
  return ["Hello."];
}

const toolEnd = (seen: any[]) => seen.find((e) => e.type === "tool_execution_end" && e.toolName === "remote_task");
const resultText = (end: any): string => (end?.result?.content ?? []).map((part: any) => part.text ?? "").join("");

/** The PC's session the delegation opened here, and pi's records as its client hands them over. */
async function remoteRun(processes: { sessions(): SessionProcess[] }) {
  const proc = await until(() => processes.sessions().find((p) => p.remote), "the remote session");
  const seen: any[] = [];
  proc.client.onEvent((event) => seen.push(event));
  return { proc, seen };
}

test("an orchestrator session delegates to a runner and gets the result, also across an interruption", { skip, timeout: 180_000 }, async (t) => {
  const app = await remotePcApp(t, { llm: { reply, delayMs: 150 } });
  const { call, processes, runner, project, home } = app;

  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: home, type: "ensure_session" }));
  const stream = await events(call, parent);
  t.after(() => stream.close());
  // The tool names the PC and its folder.
  const { data: tools } = await json(call(`/api/agent/${parent}`, { type: "get_tools" }));
  const tool = tools.find((entry: any) => entry.name === "remote_task");
  assert.equal(tool?.active, true, JSON.stringify(tools.map((entry: any) => entry.name)));
  assert.ok(tool.description.includes(`- Build box: ${project}`), tool.description);

  await call(`/api/agent/${parent}`, { type: "prompt", message: "Delegate the parts." });
  const remote = await remoteRun(processes);
  assert.equal(remote.proc.remote?.deviceName, "Build box");
  await until(() => remote.seen.some((e) => e.type === "message_update"), "the remote run to stream");

  // The PC is out of reach; its run ends there while the delegating session waits.
  await app.cut();
  await until(() => runner.status().sessions.find((s) => s.state === "idle"), "the run to end on the PC", 30_000);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(toolEnd(stream.seen), undefined, "no result before the reconnect");
  // The delegating session is still busy, its PC's session marked as disconnected.
  const running = await json(call("/api/agent/running"));
  assert.ok(running.runningSessionIds.includes(parent), JSON.stringify(running));
  assert.ok(running.remoteDisconnectedSessionIds.includes(remote.proc.sessionId));

  await app.restore();
  const end = await until(() => toolEnd(stream.seen), "the delegation's result", 60_000);
  assert.equal(end.isError, false);
  const text = resultText(end);
  assert.match(text, new RegExp(`^Remote task on Build box \\(${project}\\) completed\\. Session ID: ${remote.proc.sessionId.replace(/\./g, "\\.")}\\.`));
  assert.ok(text.includes(PIECES.join("").trim()), text);
  assert.equal(end.result.details.kind, "pi2web-remote-task");
  await until(() => stream.seen.some((e) => e.type === "agent_end"), "the delegating session's answer");
  // What the task cost on the PC counts in the delegating session (pi's appendUsage).
  const parentFile = (await json(call("/api/sessions?force=1"))).sessions.find((s: any) => s.id === parent).path;
  const usage = readFileSync(parentFile, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((e) => e.type === "usage");
  assert.deepEqual(usage.map((e) => [e.kind, e.note]), [["remote-task", `Remote task ${remote.proc.sessionId} on Build box: Parts`]]);
  assert.ok(usage[0].usage.totalTokens > 0, JSON.stringify(usage[0]));

  // The remote session is named after the task, and kept on the PC with the whole answer.
  const row = await until(async () => (await json(call("/api/sessions?force=1"))).sessions.find((s: any) => s.id === remote.proc.sessionId && s.name === "Parts"), "the PC's session in the list");
  assert.equal(row.remote.deviceName, "Build box");
  const audit = (await json(call("/api/remote/audit"))).entries.map((entry: any) => entry.event);
  assert.ok(audit.includes("task.delegated") && audit.includes("task.ended"), JSON.stringify(audit));

  // The workflow node "Remote agent": the editor lists the PC and its folders, a run gets the answer.
  const options = async (method: string) => (await json(call("/api/workflows/node-options", { method, nodeType: "pi.remoteAgent", parameters: {} }))).options;
  assert.deepEqual((await options("remotePcs")).map((o: any) => o.value), ["Build box"]);
  assert.deepEqual(await options("remoteFolders"), [{ name: project, value: project, description: "Build box" }]);
  const node = (id: string, name: string, type: string, parameters: Record<string, unknown> = {}) => ({ id, name, type, typeVersion: 1, position: [0, 0], parameters });
  const created = await json(call("/api/workflows", {
    workflow: {
      name: "To the PC",
      nodes: [node("1", "Start", "pi.manualTrigger"), node("2", "Remote", "pi.remoteAgent", { pc: "Build box", prompt: "Check the build." })],
      connections: { Start: { main: [[{ node: "Remote", type: "main", index: 0 }]] } },
    },
  }));
  const { executionId } = await json(call(`/api/workflows/${created.workflow.id}/run`, {}));
  const finished = await until(async () => {
    const answer = await json(call(`/api/workflows/executions/${executionId}?includeData=1`));
    return ["success", "error", "canceled", "crashed"].includes(answer.execution?.status) ? answer : undefined;
  }, "the workflow run", 60_000);
  assert.equal(finished.execution.status, "success", JSON.stringify(finished.execution));
  const [item] = finished.runData.Remote[0].data.main[0];
  assert.equal(item.json.text.trim(), "Build checked.");
  assert.equal(item.json.pc, "Build box");
  assert.equal(item.json.folder, project);
  assert.match(item.json.sessionId, /^remote\./);
});

test("stopping a delegating session while the PC is away answers at once; the stop ends the run after the reconnect", { skip, timeout: 180_000 }, async (t) => {
  const app = await remotePcApp(t, { llm: { reply, delayMs: 150 } });
  const { call, processes, runner, home } = app;

  const { sessionId: parent } = await json(call("/api/agent/new", { cwd: home, type: "ensure_session" }));
  const stream = await events(call, parent);
  t.after(() => stream.close());
  await call(`/api/agent/${parent}`, { type: "prompt", message: "Delegate the long task." });
  const remote = await remoteRun(processes);
  await until(() => remote.seen.some((e) => e.type === "message_update"), "the remote run to stream");

  await app.cut();
  await call(`/api/agent/${parent}`, { type: "abort" });
  const end = await until(() => toolEnd(stream.seen), "the stopped call's answer", 15_000);
  assert.match(resultText(end), /was stopped\..*Build box is not connected; the stop reaches it when it reconnects\./s);
  await until(() => stream.seen.some((e) => e.type === "agent_end"), "the delegating session to settle", 15_000);
  // The PC has not heard of the stop yet.
  assert.equal(runner.status().sessions.find((s) => s.sessionId === remote.proc.sessionId.split(".").at(-1))?.state, "running");

  await app.restore();
  const last = await until(() => remote.seen.find((e) => e.type === "message_end" && e.message?.role === "assistant"), "the remote run's end", 60_000);
  assert.equal(last.message.stopReason, "aborted");
  assert.ok(!JSON.stringify(last.message.content).includes(LONG.at(-1)?.trim() ?? ""), "the run did not finish");
});
