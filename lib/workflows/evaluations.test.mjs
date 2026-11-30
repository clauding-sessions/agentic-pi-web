import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// P6 Evaluations: dataset validation, scores, a run over the rows in mode `evaluation`, averages,
// "Check if evaluating", cancel; and Insights over the same database.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const root = mkdtempSync(join(tmpdir(), "pi-web-evaluations-"));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
test.after(() => rmSync(root, { recursive: true, force: true }));
const { createWorkflowService } = await jiti.import("./service.ts");
const { normalizeDataset, averageMetrics } = await jiti.import("./evaluations.ts");
const { scoreMetric, similarity } = await jiti.import("./nodes/evaluation.ts");
const { computeInsights } = await jiti.import("./insights.ts");

const service = createWorkflowService({ agentDir: join(root, "agent"), assertCwdAllowed: async () => {} });
await service.started;
test.after(() => service.close());

async function until(check, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("datasets and scores", () => {
  assert.deepEqual(normalizeDataset([{ input: { q: 1 }, expected: "a" }, { q: 2, expected: "b", name: "flat" }]), [
    { input: { q: 1 }, expected: "a" },
    { name: "flat", input: { q: 2 }, expected: "b" },
  ]);
  assert.throws(() => normalizeDataset({}), /array/);
  assert.throws(() => normalizeDataset([1]), /not an object/);
  assert.equal(scoreMetric({ type: "contains", actual: "The answer is Paris.", expected: "paris" }), 1);
  assert.equal(scoreMetric({ type: "exactMatch", actual: " 42 ", expected: "42" }), 1);
  assert.equal(scoreMetric({ type: "regex", actual: "id-123", pattern: "^id-\\d+$" }), 1);
  assert.equal(scoreMetric({ type: "expression", value: true }), 1);
  assert.throws(() => scoreMetric({ type: "expression", name: "x", value: "abc" }), /not a number/);
  assert.equal(similarity("kitten", "sitting"), 1 - 3 / 7);
  assert.deepEqual(averageMetrics([{ status: "success", metrics: { a: 1 } }, { status: "success", metrics: { a: 0 } }, { status: "error", metrics: {} }]), { a: 0.5, success_rate: 0.667 });
});

test("an evaluation runs every row in mode evaluation and averages the metrics", async () => {
  const workflow = service.store.create({
    name: "Capitals",
    nodes: [
      { id: "t", name: "Evaluation Trigger", type: "pi.evaluationTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "a", name: "Answer", type: "core.set", typeVersion: 1, position: [200, 0], parameters: { mode: "manual", assignments: { assignments: [{ id: "x", name: "text", type: "string", value: "={{ $json.country === 'France' ? 'Paris' : 'Rome' }}" }] } } },
      { id: "c", name: "Evaluating?", type: "core.evaluation", typeVersion: 1, position: [400, 0], parameters: { operation: "checkIfEvaluating" } },
      { id: "e", name: "Score", type: "core.evaluation", typeVersion: 1, position: [600, 0], parameters: { operation: "setMetrics", metrics: { values: [
        { name: "correct", type: "exactMatch", actual: "={{ $json.text }}", expected: "={{ $('Evaluation Trigger').item.json.expected }}" },
        { name: "length", type: "expression", value: "={{ $json.text.length }}" },
      ] } } },
    ],
    connections: {
      "Evaluation Trigger": { main: [[{ node: "Answer", type: "main", index: 0 }]] },
      Answer: { main: [[{ node: "Evaluating?", type: "main", index: 0 }]] },
      "Evaluating?": { main: [[{ node: "Score", type: "main", index: 0 }], []] },
    },
  });
  assert.throws(() => service.evaluate(workflow.id), /no rows/);
  service.evaluations.saveDataset(workflow.id, [
    { input: { country: "France" }, expected: "Paris" },
    { input: { country: "Italy" }, expected: "Rome" },
    { input: { country: "Spain" }, expected: "Madrid" },
  ]);
  const runId = service.evaluate(workflow.id);
  assert.throws(() => service.evaluate(workflow.id), /already running/);
  const run = await until(() => {
    const current = service.evaluations.run(runId);
    return current?.status !== "running" ? current : undefined;
  });
  assert.equal(run.status, "success");
  assert.equal(run.done, 3);
  assert.deepEqual(run.metrics, { correct: 0.667, length: 4.333, success_rate: 1 });
  assert.deepEqual(run.results.map((result) => result.metrics.correct), [1, 1, 0]);
  const execution = service.executions.get(run.results[0].executionId);
  assert.equal(execution.mode, "evaluation");
  assert.equal(service.evaluations.runs(workflow.id)[0].id, runId);

  // A normal run takes the second output of "Check if evaluating": no score.
  const manual = service.run({ workflow: service.store.get(workflow.id), mode: "manual", triggerNode: "Evaluation Trigger" });
  const result = await manual.result;
  assert.equal(result.runData.Score, undefined);
  assert.equal(result.runData.Answer[0].data.main[0][0].json.text, "Paris", "a manual run takes the dataset's first row");

  // Insights leave evaluation runs out unless asked.
  const from = new Date(Date.now() - 3_600_000).toISOString();
  const to = new Date(Date.now() + 60_000).toISOString();
  const insights = computeInsights(service.db, { from, to });
  assert.equal(insights.totals.runs, 1);
  assert.equal(insights.modes.evaluation, undefined);
  const all = computeInsights(service.db, { from, to, includeTests: true });
  assert.equal(all.modes.evaluation, 3);
  assert.equal(all.workflows[0].workflowId, workflow.id);
  assert.equal(all.days.reduce((sum, day) => sum + day.runs, 0), 4);
  assert.throws(() => computeInsights(service.db, { from: to, to: from }), /before/);
});

test("insights count failures, top errors and the previous range", async () => {
  const failing = service.store.create({
    name: "Fails",
    nodes: [
      { id: "m", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "s", name: "Stop", type: "core.stopAndError", typeVersion: 1, position: [200, 0], parameters: { errorMessage: "boom" } },
    ],
    connections: { Start: { main: [[{ node: "Stop", type: "main", index: 0 }]] } },
  });
  for (let index = 0; index < 2; index += 1) await service.run({ workflow: service.store.get(failing.id), mode: "trigger", triggerNode: "Start" }).done;
  const report = computeInsights(service.db, { from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString(), workflowId: failing.id });
  assert.equal(report.totals.runs, 2);
  assert.equal(report.totals.failed, 2);
  assert.equal(report.totals.failureRate, 1);
  assert.deepEqual(report.errors.map((error) => [error.message, error.node, error.count]), [["boom", "Stop", 2]]);
  assert.equal(report.previous.runs, 0);
});

test("every template becomes a valid workflow; only the folder and credentials are left to fill in", async () => {
  const { WORKFLOW_TEMPLATES } = await jiti.import("./templates.ts");
  const ids = new Set();
  for (const template of WORKFLOW_TEMPLATES) {
    assert.ok(!ids.has(template.id), `duplicate ${template.id}`);
    ids.add(template.id);
    const workflow = service.store.create({ name: template.name, nodes: structuredClone(template.nodes), connections: structuredClone(template.connections), meta: { templateId: template.id } }, "import");
    for (const [source, ports] of Object.entries(workflow.connections)) {
      assert.ok(workflow.nodes.some((entry) => entry.name === source), `${template.id}: ${source} is no node`);
      for (const outputs of Object.values(ports)) for (const connection of (outputs ?? []).flat()) assert.ok(workflow.nodes.some((entry) => entry.name === connection.node), `${template.id}: ${connection.node} is no node`);
    }
    const errors = service.validate(workflow).filter((issue) => issue.severity === "error" && !["missing_credential"].includes(issue.code) && !/folder|cwd|working/i.test(issue.message));
    assert.deepEqual(errors, [], `${template.id}: ${JSON.stringify(errors)}`);
    assert.equal(workflow.meta.templateId, template.id);
  }
});

test("executions can be filtered by a custom data value", async () => {
  const ids = service.executions.list({ limit: 2 }).items.map((item) => item.id);
  service.db.prepare("UPDATE executions SET custom_data = ? WHERE id = ?").run(JSON.stringify({ "order.id": "42" }), ids[0]);
  service.db.prepare("UPDATE executions SET custom_data = ? WHERE id = ?").run(JSON.stringify({ "order.id": "7" }), ids[1]);
  assert.deepEqual(service.executions.list({ customData: { key: "order.id", value: "42" } }).items.map((item) => item.id), [ids[0]]);
  assert.deepEqual(service.executions.list({ customData: { key: "order\".id", value: "42" } }).items.map((item) => item.id), [ids[0]], "quotes in the key cannot escape the path");
  assert.equal(service.executions.list({ customData: { key: "order", value: "42" } }).items.length, 0);
});

test("insights keep what pruning removed: a daily rollup, no double counting", () => {
  const db = service.db;
  const insert = db.prepare(`INSERT INTO executions (id, workflow_id, workflow_version_id, workflow_name, mode, status, created_at, started_at, stopped_at, cost_usd, tokens_input, tokens_output, error_message)
    VALUES (?, 'wf-rollup', 'v', 'Rollup', 'trigger', ?, ?, ?, ?, 0.5, 10, 5, ?)`);
  const day = (offset, hour = 12) => new Date(Date.UTC(2020, 0, 10 + offset, hour)).toISOString();
  insert.run("old-1", "success", day(0), day(0), day(0, 13), null);
  insert.run("old-2", "error", day(0), day(0), day(0, 12), "boom");
  insert.run("old-3", "success", day(1), day(1), day(1, 12), null);
  db.prepare(`INSERT INTO execution_agent_runs (execution_id, node_name, run_index, item_index, session_id, provider, model_id, status, cost_usd, tokens_input, tokens_output, started_at) VALUES ('old-1', 'Agent', 0, 0, 's1', 'p', 'm', 'success', 0.4, 3, 2, ?)`).run(day(0));
  const query = { from: day(-1, 0), to: day(3, 0), workflowId: "wf-rollup" };
  const before = computeInsights(db, query);
  // Prune everything older than 2021 (these three), then the report must stay the same.
  const pruned = service.executions.prune({ maxAgeDays: 1, maxCount: 1_000_000, now: Date.UTC(2021, 0, 1) });
  assert.ok(["old-1", "old-2", "old-3"].every((id) => pruned.ids.includes(id)));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM executions WHERE workflow_id = 'wf-rollup'").get().n, 0);
  const after = computeInsights(db, query);
  for (const key of ["runs", "success", "failed", "canceled", "costUsd", "tokens", "avgRuntimeMs"]) assert.equal(after.totals[key], before.totals[key], key);
  assert.deepEqual(after.days.filter((entry) => entry.runs), before.days.filter((entry) => entry.runs));
  assert.deepEqual(after.workflows.map(({ workflowId, runs, failed, costUsd }) => ({ workflowId, runs, failed, costUsd })), before.workflows.map(({ workflowId, runs, failed, costUsd }) => ({ workflowId, runs, failed, costUsd })));
  assert.deepEqual(after.models, before.models);
  assert.equal(after.modes.trigger, 3);
});
