import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createJiti } from "jiti";

// A0.1 / A0.2 (13-testing.md): a workflow with a real Pi session behind its agent node.
const root = await mkdtemp(join(tmpdir(), "pi-web-workflow-agent-"));
const agentDir = join(root, "agent");
const cwd = join(root, "project");
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(() => rm(root, { recursive: true, force: true }));

const faux = createFauxCore({ api: "wf-faux-api", provider: "wf-faux", models: [{ id: "faux-1" }] });
globalThis.__wfFauxCore = faux;
await mkdir(join(agentDir, "extensions"), { recursive: true });
await mkdir(cwd, { recursive: true });
await writeFile(join(agentDir, "extensions", "wf-faux.ts"), `export default function (pi) {
  const core = globalThis.__wfFauxCore;
  pi.registerProvider("wf-faux", { baseUrl: "http://127.0.0.1:9", apiKey: "dummy", api: core.api, streamSimple: core.streamSimple,
    models: [{ id: "faux-1", name: "Faux", reasoning: false, input: ["text"],
      cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }] });
}
`);
await writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "wf-faux", defaultModel: "faux-1" }));

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { createWorkflowService } = await jiti.import("./service.ts");
const { startRpcSession, getRpcSession } = await jiti.import("../rpc-manager.ts");
const { WORKFLOW_RUN_META_TYPE, readWorkflowRelation } = await jiti.import("./agent/meta.ts");
const { listAllSessions } = await jiti.import("../session-reader.ts");

const service = createWorkflowService({ agentDir, assertCwdAllowed: async () => {} });
test.after(() => service.close());

function connect(edges) {
  const connections = {};
  for (const [from, to, output = 0] of edges) {
    connections[from] ??= { main: [] };
    while (connections[from].main.length <= output) connections[from].main.push([]);
    connections[from].main[output].push({ node: to, type: "main", index: 0 });
  }
  return connections;
}

async function shutdown(sessionId) {
  await getRpcSession(sessionId)?.shutdown();
}

test("manual trigger → set → pi agent → if → set runs with a real Pi session", async (t) => {
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("ls", { path: "." })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("Summary: OK, all good")]),
  ]);
  const workflow = service.store.create({
    name: "Agent flow",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Topic", type: "core.set", typeVersion: 1, position: [200, 0], parameters: {
        assignments: { assignments: [{ name: "topic", type: "string", value: "release notes" }] },
      } },
      { id: "3", name: "Agent", type: "pi.agent", typeVersion: 1, position: [400, 0], parameters: {
        cwd, prompt: "=Summarize the {{ $json.topic }}", tools: "read-only", model: "wf-faux/faux-1",
      } },
      { id: "4", name: "Ok?", type: "core.if", typeVersion: 1, position: [600, 0], parameters: {
        conditions: { combinator: "and", conditions: [{ leftValue: "={{ $json.text }}", rightValue: "OK", operator: { type: "string", operation: "contains" } }] },
      } },
      { id: "5", name: "Result", type: "core.set", typeVersion: 1, position: [800, 0], parameters: {
        assignments: { assignments: [
          { name: "summary", type: "string", value: "={{ $json.text }}" },
          { name: "topic", type: "string", value: "={{ $('Topic').item.json.topic }}" },
          { name: "session", type: "string", value: "={{ $agent.sessionId }}" },
        ] },
      } },
    ],
    connections: connect([["Start", "Topic"], ["Topic", "Agent"], ["Agent", "Ok?"], ["Ok?", "Result", 0]]),
  });
  assert.deepEqual(service.validate(workflow).filter((issue) => issue.severity === "error"), []);

  const { executionId, done } = service.run({ workflow, mode: "manual" });
  const summary = await done;
  assert.equal(summary.status, "success", summary.errorMessage);

  const data = service.executions.getData(executionId);
  const agentOut = data.runData.Agent[0].data.main[0][0].json;
  assert.equal(agentOut.text, "Summary: OK, all good");
  assert.equal(agentOut.toolCalls, 1);
  assert.equal(agentOut.turns, 2);
  assert.deepEqual(agentOut.model.provider, "wf-faux");
  assert.equal(agentOut.sessionUrl, `/?session=${encodeURIComponent(agentOut.sessionId)}`);
  const result = data.runData.Result[0].data.main[0][0].json;
  assert.deepEqual(result, { summary: "Summary: OK, all good", topic: "release notes", session: agentOut.sessionId });
  assert.deepEqual(data.runData.Agent[0].metadata.agentRuns, [{ itemIndex: 0, sessionId: agentOut.sessionId }]);

  // The run is recorded and its session is a normal Pi session with the workflow entry.
  const [agentRun] = service.executions.agentRuns(executionId);
  assert.equal(agentRun.sessionId, agentOut.sessionId);
  assert.equal(agentRun.status, "success");
  assert.equal(agentRun.modelId, "faux-1");
  const lines = (await readFile(agentOut.sessionPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const relation = readWorkflowRelation(lines);
  assert.deepEqual(relation, { kind: "workflow", workflowId: workflow.id, workflowName: "Agent flow", executionId, nodeName: "Agent" });
  assert.ok(lines.some((entry) => entry.type === "custom" && entry.customType === WORKFLOW_RUN_META_TYPE));
  assert.ok(lines.some((entry) => entry.type === "session_info" && entry.name === "Agent flow · Agent"));
  const userMessage = lines.find((entry) => entry.type === "message" && entry.message.role === "user");
  const userText = typeof userMessage.message.content === "string" ? userMessage.message.content : userMessage.message.content[0].text;
  assert.match(userText, /Summarize the \n<external-data>\nrelease notes\n<\/external-data>/);

  // The session list knows the session as a workflow run.
  const listed = (await listAllSessions({ force: true })).find((session) => session.id === agentOut.sessionId);
  assert.deepEqual(listed.relation, { kind: "workflow", workflowId: workflow.id, workflowName: "Agent flow", executionId, nodeName: "Agent" });
  assert.equal(listed.name, "Agent flow · Agent");

  // A0.2: reopened after its wrapper is gone, the session keeps its tools and model.
  await shutdown(agentOut.sessionId);
  const { session } = await startRpcSession(agentOut.sessionId, agentOut.sessionPath, undefined);
  t.after(() => session.shutdown());
  assert.deepEqual(session.inner.getActiveToolNames().filter((name) => ["read", "grep", "find", "ls", "bash", "edit", "write"].includes(name)).sort(), ["find", "grep", "ls", "read"]);
  const state = await session.send({ type: "get_state" });
  assert.deepEqual(state.model, { id: "faux-1", provider: "wf-faux" });
});

test("an unknown model fails the node before a session exists and is not retried", async () => {
  const workflow = service.store.create({
    name: "Bad model",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], retryOnFail: true, maxTries: 3, waitBetweenTries: 1, parameters: {
        cwd, prompt: "hi", model: "nope/missing",
      } },
    ],
    connections: connect([["Start", "Agent"]]),
  });
  const { executionId, done } = service.run({ workflow, mode: "manual" });
  const summary = await done;
  assert.equal(summary.status, "error");
  assert.equal(summary.errorNode, "Agent");
  const run = service.executions.getData(executionId).runData.Agent[0];
  // Unknown to the runtime (model_not_found) or to every provider with credentials (model_unavailable).
  assert.ok(["model_not_found", "model_unavailable"].includes(run.error.code), run.error.code);
  assert.equal(run.metadata?.tries, undefined);
  for (const agentRun of service.executions.agentRuns(executionId)) await shutdown(agentRun.sessionId);
});

test("stopping the execution aborts the agent session", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  faux.setResponses([async () => { await gate; return fauxAssistantMessage([fauxText("late")]); }]);
  const workflow = service.store.create({
    name: "Stop me",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], parameters: { cwd, prompt: "take your time", tools: "none" } },
    ],
    connections: connect([["Start", "Agent"]]),
  });
  const { executionId, done } = service.run({ workflow, mode: "manual" });
  for (let i = 0; i < 200 && service.executions.agentRuns(executionId).length === 0; i += 1) await new Promise((r) => setTimeout(r, 20));
  service.manager.stop(executionId);
  release();
  const summary = await done;
  assert.equal(summary.status, "canceled");
  const [agentRun] = service.executions.agentRuns(executionId);
  assert.equal(agentRun.status, "canceled");
  await shutdown(agentRun.sessionId);
});

test("keepSessionAliveMs closes the session's wrapper after the run; the file stays", async () => {
  faux.setResponses([fauxAssistantMessage([fauxText("closed soon")])]);
  const workflow = service.store.create({
    name: "Short keep-alive",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], parameters: {
        cwd, prompt: "Say something", tools: "read-only", model: "wf-faux/faux-1", limits: { keepSessionAliveMs: 300 },
      } },
    ],
    connections: connect([["Start", "Agent"]]),
  });
  const { executionId, done } = service.run({ workflow, mode: "manual" });
  assert.equal((await done).status, "success");
  const out = service.executions.getData(executionId).runData.Agent[0].data.main[0][0].json;
  assert.equal(getRpcSession(out.sessionId)?.isAlive(), true);
  const until = Date.now() + 5000;
  while (getRpcSession(out.sessionId)?.isAlive() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.notEqual(getRpcSession(out.sessionId)?.isAlive(), true);
  assert.match(await readFile(out.sessionPath, "utf8"), /closed soon/);
});
