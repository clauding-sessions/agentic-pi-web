// The server's side of the bridge's workflow tools (tool-calls.ts): a session's
// tools come from its own relation, a call names only those, a builder works on
// its own workflow, and a real test run needs a one-time token and a yes.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SessionProcess } from "@pi2web/server";
import { createWorkflowService } from "@pi2web/workflows";
import { WorkflowBuilder } from "@pi2web/workflows/builder/host";
import { WorkflowToolCalls } from "./tool-calls.ts";

const procOf = (workflow: unknown) => ({ workflow }) as unknown as SessionProcess;

test("tools per session, calls only of those, the builder's question and its token", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "p2w-tool-calls-"));
  const service = createWorkflowService({ agentDir: join(root, "agent"), host: { assertCwdAllowed: async () => {} } });
  await service.started;
  t.after(async () => {
    await service.close();
    rmSync(root, { recursive: true, force: true });
  });
  const builder = new WorkflowBuilder(service);
  const calls = new WorkflowToolCalls({
    service: () => service,
    builder: () => builder,
    lists: {
      options: {} as never,
      models: async () => [
        { provider: "p", id: "priced", reasoning: true, contextWindow: 1000, cost: { input: 3, output: 15 } },
        { provider: "p", id: "free", cost: { input: 0, output: 0 } },
      ],
    },
  });
  const workflow = service.store.create({
    name: "Target",
    nodes: [
      { id: "t", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "a", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], parameters: { prompt: "x" } },
    ],
    connections: { Start: { main: [[{ node: "Agent", type: "main", index: 0 }]] } },
  });

  const plain = procOf(undefined);
  const agent = procOf({ kind: "workflow", workflowId: "w", policy: { mode: "none", allowed: [], overrides: {} }, tools: [{ name: "lookup", description: "", workflowId: workflow.id, timeoutMs: 1000 }] });
  const build = procOf({ kind: "builder", workflowId: workflow.id });

  assert.deepEqual(calls.config(plain), { tools: [] });
  assert.deepEqual(calls.config(agent).tools.map((tool) => [tool.name, tool.description, tool.timeoutMs]), [["lookup", `Runs the workflow ${workflow.id}`, 31_000]]);
  assert.equal(calls.config(build).tools.length, 13);

  // A tool the session does not have, or a builder tool in an agent's session, is refused.
  await assert.rejects(calls.call(plain, { tool: "lookup", toolCallId: "c", params: {} }), /no such tool/);
  await assert.rejects(calls.call(agent, { tool: "workflow_get", toolCallId: "c", params: {} }), /no such tool/);
  await assert.rejects(calls.call(build, { tool: "lookup", toolCallId: "c", params: {} }), /no such tool/);
  await assert.rejects(calls.call(build, { tool: "workflow_get" }), /Invalid tool call/);
  // The sub-workflow has no Execute Workflow Trigger: an error the model reads, no internals.
  const failed = await calls.call(agent, { tool: "lookup", toolCallId: "c", params: {} });
  assert.deepEqual(failed, { text: 'Error: "Target" has no Execute Workflow Trigger', isError: true });

  // The builder reads its own workflow, whatever the call says.
  const got = await calls.call(build, { tool: "workflow_get", toolCallId: "c", params: { workflowId: "other" } });
  assert.equal(JSON.parse((got as { text: string }).text).workflow.id, workflow.id);
  // The models with pi's prices, where pi knows them.
  const models = await calls.call(build, { tool: "models_list", toolCallId: "c", params: {} });
  assert.deepEqual(JSON.parse((models as { text: string }).text), [
    { model: "p/priced", reasoning: true, contextWindow: 1000, usdPerMillionTokens: { input: 3, output: 15 } },
    { model: "p/free", reasoning: false },
  ]);
  assert.match((await calls.call(build, { tool: "node_type_get", toolCallId: "c", params: {} }) as { text: string }).text, /arguments are not valid/);

  // A real test run asks first; no means no run, and a token works once.
  const proposed = await calls.call(build, { tool: "workflow_propose", toolCallId: "c", params: { summary: "s", workflow: { ...workflow, name: "New" } } });
  const proposalId = (proposed as unknown as { details: { proposalId: string } }).details.proposalId;
  const question = await calls.call(build, { tool: "workflow_test_run", toolCallId: "c2", params: { proposalId, realAgents: true } });
  assert.ok("confirm" in question);
  assert.match(question.confirm.message, /^1 agent node will start real sessions/);
  await assert.rejects(calls.confirm(agent, { token: question.token, confirmed: true }), /no longer open/);
  const asked = await calls.call(build, { tool: "workflow_test_run", toolCallId: "c3", params: { proposalId, realAgents: true } });
  assert.ok("confirm" in asked);
  assert.deepEqual(await calls.confirm(build, { token: asked.token, confirmed: false }), { text: "The person declined the real test run. A dry run costs nothing." });
  await assert.rejects(calls.confirm(build, { token: asked.token, confirmed: false }), /no longer open/);
  await assert.rejects(calls.confirm(build, { token: "x", confirmed: true }), /Invalid answer/);
  assert.deepEqual(calls.cancel(build, { toolCallId: "nothing" }), {});
});
