/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// Workflow tools over the bridge against the real system pi (T9.3): a Pi
// Agent node calls a sub-workflow as a tool, and "Build with pi" runs a
// builder session whose tools propose a change, test-run it and leave it for
// the person to accept. The server decides each session's tools from its own
// file; the bridge only registers and forwards them.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;
let project: string;
const agentDir = () => join(home, "agent");

const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));
const toolNames = (request: any): string[] => (request.tools ?? []).map((tool: any) => tool.function?.name ?? tool.name).sort();
const firstUser = (request: any): string => textOf(request.messages?.find((m: any) => m.role === "user"));
const toolResults = (request: any): string[] => (request.messages ?? []).filter((m: any) => m.role === "tool").map(textOf);

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    delayMs: 0,
    reply: (request: any) => {
      const results = toolResults(request);
      const prompt = firstUser(request);
      if (prompt.includes("Look up")) {
        return results.length ? [`Found: ${results[0]}`] : { toolCalls: [{ name: "lookup_customer", arguments: { customer: "ACME" } }] };
      }
      if (prompt.includes("Add a done step")) {
        if (results.length === 0) return { toolCalls: [{ name: "workflow_propose", arguments: { summary: "Adds a done step", patch: [{ op: "add", path: "/nodes/-", value: { name: "Done", type: "core.noOp" } }] } }] };
        if (results.length === 1) {
          const proposalId = JSON.parse(results[0] ?? "{}").proposalId;
          return { toolCalls: [{ name: "workflow_test_run", arguments: { proposalId } }] };
        }
        return ["Proposed; please review."];
      }
      return ["Hi"];
    },
  });
  home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-workflow-tools-")));
  project = join(home, "project");
  mkdirSync(project);
  writeMockAgentDir(agentDir(), llm.baseUrl);
  await ChosenFolders.at(join(home, ".p2w-state")).add(project);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function until<T>(read: () => T | Promise<T>, what: string, ms = 60_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

const main = (node: string) => ({ node, type: "main", index: 0 });

test("a Pi Agent node calls a sub-workflow as a tool; only its own tools reach the model", { skip, timeout: 120_000 }, async (t) => {
  const { call } = realPiTestApp(t, [...MODULES], home, agentDir());
  const sub = await json(call("/api/workflows", { workflow: {
    name: "Lookup",
    nodes: [
      { id: "1", name: "Called", type: "pi.executeWorkflowTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Answer", type: "core.set", typeVersion: 1, position: [200, 0], parameters: { assignments: { assignments: [{ name: "tier", type: "string", value: "={{ $json.customer }} is gold" }] } } },
    ],
    connections: { Called: { main: [[main("Answer")]] } },
  } }));
  assert.ok(sub.workflow?.id, JSON.stringify(sub));
  const created = await json(call("/api/workflows", { workflow: {
    name: "Caller",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], parameters: { cwd: project, prompt: "Look up ACME", tools: "read-only", model: "mock/mock-1" } },
      { id: "3", name: "Tool", type: "pi.workflowTool", typeVersion: 1, position: [200, 200], parameters: { name: "lookup_customer", description: "Finds a customer's tier", workflowId: sub.workflow.id, inputSchema: "{\"type\":\"object\",\"properties\":{\"customer\":{\"type\":\"string\"}}}" } },
    ],
    connections: { Start: { main: [[main("Agent")]] }, Tool: { ai_tool: [[{ node: "Agent", type: "ai_tool", index: 0 }]] } },
  } }));
  assert.ok(created.workflow?.id, JSON.stringify(created));
  const run = await json(call(`/api/workflows/${created.workflow.id}/run`, {}));
  const done = await until(async () => {
    const answer = await json(call(`/api/workflows/executions/${run.executionId}?includeData=1`));
    return ["success", "error", "canceled", "crashed"].includes(answer.execution?.status) ? answer : undefined;
  }, "the execution");
  assert.equal(done.execution.status, "success", JSON.stringify(done.runData?.Agent?.[0]?.error ?? done.execution));
  assert.equal(done.runData.Agent[0].data.main[0][0].json.text, 'Found: {\n  "tier": "ACME is gold"\n}');
  const request: any = llm.requests.find((r: any) => firstUser(r).includes("Look up"));
  const tools = toolNames(request);
  assert.ok(tools.includes("lookup_customer"), tools.join(","));
  assert.ok(!tools.includes("workflow_propose") && !tools.includes("bash"), tools.join(","));
  const schema = (request.tools as any[]).find((tool) => (tool.function?.name ?? tool.name) === "lookup_customer");
  assert.deepEqual(Object.keys((schema.function?.parameters ?? schema.parameters).properties), ["customer"]);
  // The sub-workflow ran as an integrated execution of its own.
  const subRuns = await json(call(`/api/workflows/executions?workflowId=${sub.workflow.id}`));
  assert.equal(subRuns.executions?.[0]?.mode ?? subRuns.items?.[0]?.mode, "integrated", JSON.stringify(subRuns).slice(0, 300));
});

test("Build with pi: the builder session proposes and test-runs through its tools; the person accepts", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const created = await json(call("/api/workflows", { workflow: {
    name: "Built",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Set", type: "core.set", typeVersion: 1, position: [200, 0], parameters: {} },
    ],
    connections: { Start: { main: [[main("Set")]] } },
  } }));
  const id = created.workflow.id;
  assert.deepEqual(await json(call(`/api/workflows/${id}/builder`)), {});
  assert.equal((await call(`/api/workflows/${id}/builder`, { message: "  " })).status, 400);
  assert.equal((await call(`/api/workflows/${id}/builder`, { message: "/pi2web-bridge x" })).status, 400);

  const sent = await call(`/api/workflows/${id}/builder`, { message: "Add a done step", provider: "mock", modelId: "mock-1" });
  assert.equal(sent.status, 201);
  const { sessionId, created: isNew } = (await sent.json()) as any;
  assert.equal(isNew, true);
  assert.deepEqual(await json(call(`/api/workflows/${id}/builder`)), { sessionId });

  const proposal = await until(async () => (await json(call(`/api/workflows/${id}/builder/proposal`))).proposal, "the proposal");
  assert.equal(proposal.summary, "Adds a done step");
  assert.deepEqual(proposal.diff.added, ["Done"]);
  await until(() => llm.requests.some((r: any) => firstUser(r).includes("Add a done step") && toolResults(r).length === 2), "the test run's result");
  const request = llm.requests.find((r: any) => firstUser(r).includes("Add a done step") && toolResults(r).length === 2);
  const testRun = JSON.parse(toolResults(request)[1] ?? "{}");
  assert.equal(testRun.status, "success");
  assert.equal(testRun.dryRun, true);
  // The builder has its own tools and read, nothing that changes files.
  const tools = toolNames(request);
  assert.ok(tools.includes("workflow_get") && tools.includes("read"), tools.join(","));
  assert.ok(!tools.includes("bash") && !tools.includes("write") && !tools.includes("lookup_customer"), tools.join(","));

  // The session file names the workflow right after its header.
  const proc = processes.get(sessionId);
  assert.ok(proc?.sessionFile);
  const lines = readFileSync(proc.sessionFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines[1].customType, "pi-web:workflow-builder");
  assert.equal(lines[1].data.workflowId, id);

  // A stale version conflicts; the current one saves the proposal as the builder's.
  assert.equal((await call(`/api/workflows/${id}/builder/proposal/${proposal.id}`, { action: "accept", versionId: "stale" })).status, 409);
  const accepted = await json(call(`/api/workflows/${id}/builder/proposal/${proposal.id}`, { action: "accept", versionId: created.workflow.versionId }));
  assert.deepEqual(accepted.workflow.nodes.map((node: any) => node.name), ["Start", "Set", "Done"]);
  assert.equal(accepted.workflow.meta.builderSessionId, sessionId);
  assert.deepEqual(await json(call(`/api/workflows/${id}/builder/proposal`)), {});

  // The editor's draft reaches the builder; a draft that is no workflow is refused.
  assert.equal((await call(`/api/workflows/${id}/builder/draft`, { workflow: { ...accepted.workflow, name: "Draft" } }, "PUT")).status, 204);
  assert.equal((await call(`/api/workflows/${id}/builder/draft`, { workflow: { nodes: "x" } }, "PUT")).status, 400);

  // A second message goes to the same session.
  const again = await call(`/api/workflows/${id}/builder`, { message: "Hello again" });
  assert.equal(again.status, 200);
  assert.equal(((await again.json()) as any).sessionId, sessionId);
});
