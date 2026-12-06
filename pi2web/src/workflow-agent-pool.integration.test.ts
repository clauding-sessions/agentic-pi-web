/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// The workflow agents' own process limit (T9.3/6) against the real system pi:
// with one agent process allowed, a second agent node waits for it instead of
// failing, an idle agent session gives its place up, and a node whose time
// limit runs out while waiting fails with agent_timeout.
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
let home: string;
let project: string;
const agentDir = () => join(home, "agent");

before(async () => {
  if (skip) return;
  // About 1.5 s per answer, 6 s for a long one: long enough to see a second agent wait.
  const words = (count: number) => Array.from({ length: count }, () => "word ");
  llm = await startMockLlm({ delayMs: 30, reply: (request: any) => words(JSON.stringify(request.messages ?? []).includes("at length") ? 200 : 50) });
  home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-workflow-pool-")));
  project = join(home, "project");
  mkdirSync(project);
  writeMockAgentDir(agentDir(), llm.baseUrl);
  const models = JSON.parse(readFileSync(join(agentDir(), "models.json"), "utf8"));
  writeFileSync(join(agentDir(), "models.json"), JSON.stringify(models));
  await ChosenFolders.at(join(home, ".p2w-state")).add(project);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function until<T>(read: () => T | Promise<T>, what: string, ms = 60_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

const agentFlow = (name: string, limits: Record<string, number> = {}, prompt = "write something") => ({
  name,
  nodes: [
    { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
    { id: "2", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], parameters: { cwd: project, prompt, tools: "chatOnly", model: "mock/mock-1", limits } },
  ],
  connections: { Start: { main: [[{ node: "Agent", type: "main", index: 0 }]] } },
});

async function setup(t: { after(fn: () => unknown): void }) {
  const app = realPiTestApp(t, [...MODULES], home, agentDir());
  const settings = await json(app.call("/api/workflows/settings"));
  assert.ok([1, 5].includes(settings.maxAgentProcesses), "5 by default; 1 once a test set it");
  assert.equal((await app.call("/api/workflows/settings", { ...settings, maxAgentProcesses: 1 }, "PUT")).status, 200);
  const start = async (workflow: unknown) => {
    const created = await json(app.call("/api/workflows", { workflow }));
    return (await json(app.call(`/api/workflows/${created.workflow.id}/run`, {}))).executionId as string;
  };
  const finished = (executionId: string) => until(async () => {
    const answer = await json(app.call(`/api/workflows/executions/${executionId}?includeData=1`));
    return ["success", "error", "canceled", "crashed"].includes(answer.execution?.status) ? answer : undefined;
  }, `execution ${executionId}`);
  const sessionOf = (executionId: string) => until(async () => (await json(app.call(`/api/workflows/executions/${executionId}`))).agentRuns?.[0]?.sessionId as string | undefined, "the agent session");
  return { ...app, start, finished, sessionOf };
}

test("one agent process allowed: the second agent waits for the first instead of failing", { skip, timeout: 120_000 }, async (t) => {
  const { processes, start, finished, sessionOf } = await setup(t);
  const first = await start(agentFlow("First"));
  const firstSession = await sessionOf(first);
  await until(() => processes.get(firstSession)?.running, "the first agent to run");
  const second = await start(agentFlow("Second"));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(processes.workflowPool.size, 1, "the second agent has no process yet");

  const [a, b] = [await finished(first), await finished(second)];
  assert.equal(a.execution.status, "success", JSON.stringify(a.runData?.Agent?.[0]?.error));
  assert.equal(b.execution.status, "success", JSON.stringify(b.runData?.Agent?.[0]?.error));
  // The first session, idle after its run (kept open for 120 s), gave its place up.
  assert.equal(processes.get(firstSession), undefined);
  assert.notEqual(b.agentRuns[0].sessionId, firstSession);
});

test("a node whose time limit runs out while it waits fails with agent_timeout", { skip, timeout: 120_000 }, async (t) => {
  const { processes, start, finished, sessionOf, call } = await setup(t);
  const busy = await start(agentFlow("Busy", {}, "write at length"));
  await until(async () => processes.get(await sessionOf(busy))?.running, "the busy agent to run");
  const late = await finished(await start(agentFlow("Late", { timeoutMs: 1_000 })));
  assert.equal(late.execution.status, "error");
  assert.equal(late.runData.Agent[0].error.code, "agent_timeout");
  assert.match(late.runData.Agent[0].error.message, /Agent processes/);
  await call(`/api/workflows/executions/${busy}/stop`, {});
});
