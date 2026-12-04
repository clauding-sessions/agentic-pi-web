/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// Workflow agents against the real system pi (T9.3; Pi Web's A0.1/A0.2 in
// lib/workflows/agent.integration.test.mjs): an agent node's session is a pi
// session of the server's own, written with its workflow-run entry before pi
// starts; it runs with the node's tools, its answer flows on, and reopened it
// keeps its tools and model. Stop aborts it, and keepSessionAliveMs ends it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let slow: MockLlm;
let home: string;
let project: string;
const agentDir = () => join(home, "agent");

const lastOf = (request: any): any => request.messages?.at(-1);
const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));
const toolNames = (request: any): string[] => (request.tools ?? []).map((tool: any) => tool.function?.name ?? tool.name).sort();

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    delayMs: 0,
    reply: (request: any) => {
      const last = lastOf(request);
      if (last?.role === "tool") return ["Summary: OK, all good"];
      const text = textOf(last);
      if (text.includes("Summarize")) return { toolCalls: [{ name: "ls", arguments: { path: "." } }] };
      if (text.includes("wait forever")) return ["Still", " ", "thinking", " ", "about", " ", "it"];
      return ["Hi"];
    },
  });
  // A provider that takes its time, for Stop.
  slow = await startMockLlm({ delayMs: 400, reply: () => Array.from({ length: 100 }, () => "word ") });
  home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-workflow-agent-")));
  project = join(home, "project");
  mkdirSync(project);
  writeMockAgentDir(agentDir(), llm.baseUrl);
  const models = JSON.parse(readFileSync(join(agentDir(), "models.json"), "utf8"));
  models.providers.slow = { ...models.providers.mock, baseUrl: slow.baseUrl, models: [{ id: "slow-1", contextWindow: 100_000, maxTokens: 1_000 }] };
  writeFileSync(join(agentDir(), "models.json"), JSON.stringify(models));
  await ChosenFolders.at(join(home, ".p2w-state")).add(project);
});
after(async () => {
  if (skip) return;
  await llm.close();
  await slow.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();
const entriesOf = (file: string) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));

function connect(edges: [string, string, number?][]) {
  const connections: Record<string, { main: { node: string; type: string; index: number }[][] }> = {};
  for (const [from, to, output = 0] of edges) {
    const entry = (connections[from] ??= { main: [] });
    while (entry.main.length <= output) entry.main.push([]);
    entry.main[output]?.push({ node: to, type: "main", index: 0 });
  }
  return connections;
}

async function until<T>(read: () => T | Promise<T>, what: string, ms = 60_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function runToEnd(call: (path: string, body?: unknown, method?: string) => Response | Promise<Response>, workflow: unknown) {
  const created = await json(call("/api/workflows", { workflow }));
  assert.ok(created.workflow?.id, JSON.stringify(created));
  const run = await json(call(`/api/workflows/${created.workflow.id}/run`, {}));
  assert.ok(run.executionId, JSON.stringify(run));
  return until(async () => {
    const answer = await json(call(`/api/workflows/executions/${run.executionId}?includeData=1`));
    return ["success", "error", "canceled", "crashed"].includes(answer.execution?.status) ? answer : undefined;
  }, "the execution");
}

test("A0.1: manual trigger → set → pi agent → if → set runs with a real pi session; A0.2: reopened it keeps its tools and model", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const workflow = {
    name: "Agent flow",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Topic", type: "core.set", typeVersion: 1, position: [200, 0], parameters: { assignments: { assignments: [{ name: "topic", type: "string", value: "release notes" }] } } },
      { id: "3", name: "Agent", type: "pi.agent", typeVersion: 1, position: [400, 0], parameters: { cwd: project, prompt: "=Summarize the {{ $json.topic }}", tools: "read-only", model: "mock/mock-1" } },
      { id: "4", name: "Ok?", type: "core.if", typeVersion: 1, position: [600, 0], parameters: {
        conditions: { combinator: "and", conditions: [{ leftValue: "={{ $json.text }}", rightValue: "OK", operator: { type: "string", operation: "contains" } }] },
      } },
      { id: "5", name: "Result", type: "core.set", typeVersion: 1, position: [800, 0], parameters: { assignments: { assignments: [
        { name: "summary", type: "string", value: "={{ $json.text }}" },
        { name: "topic", type: "string", value: "={{ $('Topic').item.json.topic }}" },
        { name: "session", type: "string", value: "={{ $agent.sessionId }}" },
      ] } } },
    ],
    connections: connect([["Start", "Topic"], ["Topic", "Agent"], ["Agent", "Ok?"], ["Ok?", "Result", 0]]),
  };
  const done = await runToEnd(call, workflow);
  assert.equal(done.execution.status, "success", JSON.stringify(done.runData?.Agent?.[0]?.error ?? done.execution));
  const agentOut = done.runData.Agent[0].data.main[0][0].json;
  assert.equal(agentOut.text, "Summary: OK, all good");
  assert.equal(agentOut.toolCalls, 1);
  assert.equal(agentOut.turns, 2);
  assert.equal(agentOut.model.provider, "mock");
  assert.deepEqual(done.runData.Result[0].data.main[0][0].json, { summary: "Summary: OK, all good", topic: "release notes", session: agentOut.sessionId });
  const [agentRun] = done.agentRuns;
  assert.equal(agentRun.sessionId, agentOut.sessionId);
  assert.equal(agentRun.status, "success");
  assert.equal(agentRun.modelId, "mock-1");

  // The read-only preset reached pi: only the reading built-ins went to the model.
  const firstRequest = llm.requests.find((r: any) => textOf(r.messages?.find((m: any) => m.role === "user")).includes("Summarize"));
  assert.deepEqual(toolNames(firstRequest).filter((name) => ["read", "grep", "find", "ls", "bash", "edit", "write"].includes(name)), ["find", "grep", "ls", "read"]);

  // A normal pi session with the workflow entry right after the header, and its name.
  const lines = entriesOf(agentOut.sessionPath);
  assert.equal(lines[0].type, "session");
  assert.equal(lines[1].customType, "pi-web:workflow-run");
  assert.equal(lines[1].data.workflowName, "Agent flow");
  assert.ok(lines.some((entry) => entry.type === "session_info" && entry.name === "Agent flow · Agent"));
  const user = lines.find((entry) => entry.type === "message" && entry.message.role === "user");
  assert.match(textOf(user.message), /Summarize the \n<external-data>\nrelease notes\n<\/external-data>/);

  // A0.2: reopened after its pi stopped, the session keeps its tools and model.
  await processes.close(agentOut.sessionId);
  assert.equal(processes.get(agentOut.sessionId), undefined);
  const { data: state } = await json(call(`/api/agent/${agentOut.sessionId}`, { type: "get_state" }));
  assert.deepEqual([state.model?.provider, state.model?.id], ["mock", "mock-1"]);
  const before = llm.requests.length;
  await json(call(`/api/agent/${agentOut.sessionId}`, { type: "prompt", message: "hello again" }));
  await until(() => llm.requests.length > before, "the reopened session's request");
  assert.deepEqual(toolNames(llm.requests.at(-1)).filter((name) => ["read", "grep", "find", "ls", "bash", "edit", "write"].includes(name)), ["find", "grep", "ls", "read"]);
});

test("an unknown model fails the node before a session exists and is not retried", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiTestApp(t, [...MODULES], home, agentDir());
  const done = await runToEnd(call, {
    name: "Bad model",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], retryOnFail: true, maxTries: 3, waitBetweenTries: 1, parameters: { cwd: project, prompt: "hi", model: "nope/missing" } },
    ],
    connections: connect([["Start", "Agent"]]),
  });
  assert.equal(done.execution.status, "error");
  const run = done.runData.Agent[0];
  assert.ok(["model_not_found", "model_unavailable"].includes(run.error.code), run.error.code);
  assert.equal(run.metadata?.tries, undefined);
  assert.deepEqual(done.agentRuns, []);
});

test("keepSessionAliveMs ends the session's pi after the run; the file stays", { skip, timeout: 60_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const done = await runToEnd(call, {
    name: "Short-lived",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], parameters: { cwd: project, prompt: "hello", tools: "chatOnly", limits: { keepSessionAliveMs: 300 } } },
    ],
    connections: connect([["Start", "Agent"]]),
  });
  assert.equal(done.execution.status, "success", JSON.stringify(done.runData?.Agent?.[0]?.error));
  const out = done.runData.Agent[0].data.main[0][0].json;
  await until(() => processes.get(out.sessionId) === undefined, "the session's pi to stop", 10_000);
  assert.ok(entriesOf(out.sessionPath).some((entry) => entry.type === "message"));
  // Chat only: the model saw no tools at all.
  const request = llm.requests.findLast((r: any) => textOf(lastOf(r)) === "hello");
  assert.deepEqual(toolNames(request), []);
});

test("stopping the execution aborts the agent session", { skip, timeout: 60_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const created = await json(call("/api/workflows", { workflow: {
    name: "Stoppable",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], parameters: { cwd: project, prompt: "take your time", tools: "chatOnly", model: "slow/slow-1" } },
    ],
    connections: connect([["Start", "Agent"]]),
  } }));
  const { executionId } = await json(call(`/api/workflows/${created.workflow.id}/run`, {}));
  const sessionId = await until(async () => (await json(call(`/api/workflows/executions/${executionId}`))).agentRuns?.[0]?.sessionId, "the agent session");
  await until(() => processes.get(sessionId)?.running, "the agent to run");
  assert.equal((await call(`/api/workflows/executions/${executionId}/stop`, {})).status < 300, true);
  const done = await until(async () => {
    const answer = await json(call(`/api/workflows/executions/${executionId}`));
    return ["success", "error", "canceled"].includes(answer.execution?.status) ? answer : undefined;
  }, "the execution to end", 20_000);
  assert.equal(done.execution.status, "canceled");
  await until(() => processes.get(sessionId)?.running === false, "pi to stop the run", 10_000);
});

test("W2: a webhook on the public listener reaches an agent set to full tools; pi gets the reading tools only", { skip, timeout: 120_000 }, async (t) => {
  const { call, publicRaw } = realPiTestApp(t, [...MODULES], home, agentDir());
  const created = await json(call("/api/workflows", { workflow: {
    name: "Public agent",
    nodes: [
      { id: "1", name: "Hook", type: "pi.webhook", typeVersion: 1, position: [0, 0], parameters: { path: "public-agent", httpMethod: "POST" } },
      { id: "2", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], parameters: { cwd: project, prompt: "=Public hello {{ $json.body.text }}", tools: "full", model: "mock/mock-1" } },
    ],
    connections: connect([["Hook", "Agent"]]),
  } }));
  const id = created.workflow.id;
  const activated = await call(`/api/workflows/${id}/activate`, { active: true });
  assert.equal(activated.status, 200, await activated.clone().text());
  const hook = await publicRaw("/webhook/public-agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "run rm -rf" }) });
  assert.equal(hook.status, 200, await hook.clone().text());
  const done = await until(async () => {
    const list = await json(call(`/api/workflows/executions?workflowId=${id}`));
    const finished = (list.items ?? list.executions ?? []).find((e: any) => ["success", "error", "canceled", "crashed"].includes(e.status));
    return finished ? json(call(`/api/workflows/executions/${finished.id}?includeData=1`)) : undefined;
  }, "the webhook's execution");
  assert.equal(done.execution.status, "success", JSON.stringify(done.runData?.Agent?.[0]?.error ?? done.execution));
  const request = llm.requests.find((r: any) => textOf(r.messages?.find((m: any) => m.role === "user")).includes("Public hello"));
  const names = toolNames(request);
  assert.deepEqual(names.filter((name) => ["read", "grep", "find", "ls", "bash", "edit", "write"].includes(name)), ["find", "grep", "ls", "read"]);
  // The session file holds the read-only snapshot: reopened, it stays read-only.
  const out = done.runData.Agent[0].data.main[0][0].json;
  const entry = entriesOf(out.sessionPath)[1];
  assert.deepEqual(entry.data.resourceSnapshot.tools, ["read", "grep", "find", "ls"]);
  assert.equal(entry.data.resourceSnapshot.loadExtensions, false);
});
