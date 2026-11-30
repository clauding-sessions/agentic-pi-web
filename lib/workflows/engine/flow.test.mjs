import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// P4 (05-core-nodes.md, 02 §1, §12, 08 §3): Switch, Filter, Loop Over Items, Wait in the process,
// as a persisted wait resumed by time (also after a restart) and by its webhook, Stop on a wait,
// the retry of a failed execution and the partial run of "Execute step".
const jiti = createJiti(import.meta.url, { interopDefault: true });
const root = mkdtempSync(join(tmpdir(), "pi-web-workflow-flow-"));
const agentDir = join(root, "agent");
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(() => rmSync(root, { recursive: true, force: true }));

const { createWorkflowService, getWorkflowService, resetWorkflowServiceForTests } = await jiti.import("../service.ts");
const { retryState, partialRunState } = await jiti.import("./continue.ts");
const { resumeWebhook } = await jiti.import("./resume-route.ts");

let service = createWorkflowService({ agentDir, assertCwdAllowed: async () => {}, startTriggers: false });
test.after(() => service.close());

const node = (name, type, parameters = {}, position = [0, 0], extra = {}) => ({ id: name.replace(/\W/g, "_"), name, type, typeVersion: 1, position, parameters, ...extra });
function connect(edges) {
  const connections = {};
  for (const [from, to, output = 0, input = 0] of edges) {
    connections[from] ??= { main: [] };
    while (connections[from].main.length <= output) connections[from].main.push([]);
    connections[from].main[output].push({ node: to, type: "main", index: input });
  }
  return connections;
}
const condition = (left, operation, right, type = "number") => ({ combinator: "and", options: { caseSensitive: true, typeValidation: "loose" }, conditions: [{ leftValue: left, rightValue: right, operator: { type, operation } }] });
const set = (name, field, value, position, type = typeof value === "number" || /\* \d/.test(String(value)) ? "number" : "string") => node(name, "core.set", { mode: "manual", includeOtherFields: true, assignments: { assignments: [{ id: field, name: field, value, type }] } }, position);
async function run(workflow, extra = {}) {
  const started = service.run({ workflow, mode: "manual", triggerNode: "Start", ...extra });
  const [summary, result] = await Promise.all([started.done, started.result]);
  return { summary, result, executionId: started.executionId };
}
const items = (result, name, output = 0, runIndex) => {
  const runs = result.runData[name];
  const target = runs[runIndex ?? runs.length - 1];
  return (target.data?.main?.[output] ?? []).map((item) => item.json);
};
const start = (values) => ({ triggerItems: values.map((json) => ({ json })) });

test("Switch routes by rules with a fallback output, or by an expression", async () => {
  const workflow = service.store.create({
    name: "Switch",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Route", "core.switch", { mode: "rules", rules: { values: [
        { conditions: condition("={{ $json.n }}", "lt", 10) },
        { conditions: condition("={{ $json.n }}", "lt", 100), renameOutput: true, outputKey: "medium" },
      ] }, options: { fallbackOutput: "extra" } }, [200, 0]),
      node("ByExpression", "core.switch", { mode: "expression", numberOutputs: 3, output: "={{ $json.n % 3 }}" }, [200, 300]),
    ],
    connections: connect([["Start", "Route"], ["Start", "ByExpression"]]),
  });
  const { summary, result } = await run(workflow, start([{ n: 1 }, { n: 50 }, { n: 500 }, { n: 7 }]));
  assert.equal(summary.status, "success", summary.errorMessage);
  assert.deepEqual(items(result, "Route", 0).map((json) => json.n), [1, 7]);
  assert.deepEqual(items(result, "Route", 1).map((json) => json.n), [50]);
  assert.deepEqual(items(result, "Route", 2).map((json) => json.n), [500]);
  assert.deepEqual(items(result, "ByExpression", 1).map((json) => json.n), [1, 7]);
  assert.deepEqual(items(result, "ByExpression", 2).map((json) => json.n), [50, 500]);
  const ports = service.registry.get("core.switch").definition.outputNames(workflow.nodes[1].parameters);
  assert.deepEqual(ports, ["0", "medium", "Fallback"]);
});

test("Filter keeps matches and can output the discarded items", async () => {
  const workflow = service.store.create({
    name: "Filter",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Keep", "core.filter", { conditions: condition("={{ $json.ok }}", "true", undefined, "boolean"), options: { discardedOutput: true } }, [200, 0]),
    ],
    connections: connect([["Start", "Keep"]]),
  });
  const { result } = await run(workflow, start([{ ok: true, id: 1 }, { ok: false, id: 2 }, { ok: true, id: 3 }]));
  assert.deepEqual(items(result, "Keep", 0).map((json) => json.id), [1, 3]);
  assert.deepEqual(items(result, "Keep", 1).map((json) => json.id), [2]);
});

test("Loop Over Items runs the loop body per batch and outputs all results on done", async () => {
  const workflow = service.store.create({
    name: "Loop",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Loop", "core.loopOverItems", { batchSize: 2 }, [200, 0]),
      set("Body", "seen", "={{ $json.n * 10 }}", [400, 100]),
      node("After", "core.noOp", {}, [400, -100]),
    ],
    connections: connect([["Start", "Loop"], ["Loop", "After", 0], ["Loop", "Body", 1], ["Body", "Loop"]]),
  });
  const { summary, result } = await run(workflow, start([1, 2, 3, 4, 5].map((n) => ({ n }))));
  assert.equal(summary.status, "success", summary.errorMessage);
  assert.equal(result.runData.Body.length, 3);
  assert.equal(result.runData.Loop.length, 4);
  assert.deepEqual(items(result, "After").map((json) => json.seen), [10, 20, 30, 40, 50]);
});

test("$('Loop').context shows the run index and whether items are left", async () => {
  const workflow = service.store.create({
    name: "Loop context",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Loop", "core.loopOverItems", { batchSize: 2 }, [200, 0]),
      set("Body", "ctx", "={{ $('Loop').context.currentRunIndex + ':' + $('Loop').context.noItemsLeft + ':' + $('Loop').context.maxRunIndex + ':' + ($('Loop').context._remaining === undefined) }}", [400, 100]),
      node("After", "core.noOp", {}, [400, -100]),
    ],
    connections: connect([["Start", "Loop"], ["Loop", "After", 0], ["Loop", "Body", 1], ["Body", "Loop"]]),
  });
  const { summary, result } = await run(workflow, start([1, 2, 3, 4, 5].map((n) => ({ n }))));
  assert.equal(summary.status, "success", summary.errorMessage);
  assert.deepEqual(items(result, "After").map((json) => json.ctx), ["0:false:3:true", "0:false:3:true", "1:false:3:true", "1:false:3:true", "2:true:3:true"]);
});

test("a short Wait stays in the process", async () => {
  const workflow = service.store.create({
    name: "Short wait",
    nodes: [node("Start", "pi.manualTrigger"), node("Wait", "core.wait", { resume: "timeInterval", amount: 0.2, unit: "seconds" }, [200, 0])],
    connections: connect([["Start", "Wait"]]),
  });
  const begin = Date.now();
  const { summary } = await run(workflow, start([{ a: 1 }]));
  assert.equal(summary.status, "success");
  assert.ok(Date.now() - begin >= 180);
});

test("a long Wait parks the execution, frees the slot and resumes by time, also after a restart", async () => {
  const workflow = service.store.create({
    name: "Long wait",
    nodes: [
      node("Start", "pi.manualTrigger"),
      set("Before", "step", "before", [200, 0]),
      node("Wait", "core.wait", { resume: "timeInterval", amount: 5, unit: "minutes" }, [400, 0]),
      set("After", "step2", "={{ $json.step }} then after", [600, 0]),
    ],
    connections: connect([["Start", "Before"], ["Before", "Wait"], ["Wait", "After"]]),
  });
  const { summary, executionId } = await run(workflow, start([{ x: 1 }]));
  assert.equal(summary.status, "waiting");
  assert.ok(summary.waitTill);
  assert.equal(service.manager.runningCount, 0);
  assert.equal(service.executions.getData(executionId).runData.Wait[0].executionStatus, "waiting");
  // Nothing is due yet.
  assert.equal(service.manager.sweepWaiting(new Date()), 0);
  // A restart: a new service on the same files resumes it when the time has come.
  await service.close();
  service = createWorkflowService({ agentDir, assertCwdAllowed: async () => {}, startTriggers: false });
  assert.equal(service.executions.get(executionId).status, "waiting");
  assert.equal(service.manager.sweepWaiting(new Date(Date.now() + 6 * 60_000)), 1);
  for (let i = 0; i < 100 && service.executions.get(executionId).status !== "success"; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  const finished = service.executions.get(executionId);
  assert.equal(finished.status, "success", finished.errorMessage);
  const data = service.executions.getData(executionId);
  assert.equal(data.runData.Wait.length, 1);
  assert.equal(data.runData.Wait[0].executionStatus, "success");
  assert.equal(data.runData.After[0].data.main[0][0].json.step2, "before then after");
  assert.equal(data.runData.Before.length, 1);
});

test("a webhook Wait resumes once through its resume URL with the request as item; Stop cancels a wait", async () => {
  await resetWorkflowServiceForTests();
  await service.close();
  service = getWorkflowService();
  const workflow = service.store.create({
    name: "Webhook wait",
    nodes: [
      node("Start", "pi.manualTrigger"),
      set("Url", "resumeUrl", "={{ $execution.resumeUrl }}", [200, 0]),
      node("Wait", "core.wait", { resume: "webhook", httpMethod: "POST", responseMode: "onReceived" }, [400, 0]),
      node("After", "core.noOp", {}, [600, 0]),
    ],
    connections: connect([["Start", "Url"], ["Url", "Wait"], ["Wait", "After"]]),
  });
  const { summary, executionId } = await run(workflow, start([{}]));
  assert.equal(summary.status, "waiting");
  assert.equal(summary.waitTill, undefined);
  const url = service.executions.getData(executionId).runData.Url[0].data.main[0][0].json.resumeUrl;
  const token = url.split("/").pop();
  assert.match(url, new RegExp(`/webhook-waiting/${executionId}/`));
  const call = (method, tokenValue, body) => resumeWebhook(new Request(`http://localhost/webhook-waiting/${executionId}/${tokenValue}`, { method, headers: { "content-type": "application/json" }, body }), { params: Promise.resolve({ executionId, token: tokenValue }) });
  assert.equal((await call("POST", "wrong-token", "{}")).status, 404);
  assert.equal((await call("GET", token)).status, 405);
  const answer = await call("POST", token, JSON.stringify({ approved: true }));
  assert.equal(answer.status, 200);
  for (let i = 0; i < 100 && service.executions.get(executionId).status !== "success"; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  const data = service.executions.getData(executionId);
  assert.equal(data.runData.After[0].data.main[0][0].json.body.approved, true);
  // The token was for one wait.
  assert.equal((await call("POST", token, "{}")).status, 404);

  // Stop on a waiting execution ends it canceled.
  const second = await run(workflow, start([{}]));
  assert.equal(second.summary.status, "waiting");
  assert.equal(service.manager.stop(second.executionId), true);
  assert.equal(service.executions.get(second.executionId).status, "canceled");
});

test("retry starts at the failed node with the earlier run data; partial runs keep clean ancestors", async () => {
  const failing = {
    name: "Retry",
    nodes: [
      node("Start", "pi.manualTrigger"),
      set("Prepare", "value", "={{ $json.n * 2 }}", [200, 0]),
      node("Check", "core.stopAndError", { errorType: "message", errorMessage: "broken" }, [400, 0]),
    ],
    connections: connect([["Start", "Prepare"], ["Prepare", "Check"]]),
  };
  const workflow = service.store.create(failing);
  const first = await run(workflow, start([{ n: 21 }]));
  assert.equal(first.summary.status, "error");
  const previous = service.executions.getData(first.executionId);
  // The fixed workflow: the failing node replaced by a pass-through under the same name.
  const fixed = { ...workflow, nodes: workflow.nodes.map((entry) => (entry.name === "Check" ? node("Check", "core.noOp", {}, [400, 0]) : entry)) };
  const state = retryState(previous.runData, first.summary.errorNode, fixed);
  assert.equal(state.stack[0].node, "Check");
  const retried = service.run({ workflow: fixed, mode: "retry", retryOf: first.executionId, triggerNode: "Start", resume: state });
  const [retrySummary, retryResult] = await Promise.all([retried.done, retried.result]);
  assert.equal(retrySummary.status, "success", retrySummary.errorMessage);
  assert.equal(retryResult.runData.Prepare[0].startTime, previous.runData.Prepare[0].startTime);
  assert.equal(retryResult.runData.Check[0].data.main[0][0].json.value, 42);
  assert.equal(service.executions.get(first.executionId).retrySuccessId, retried.executionId);

  // Partial run: only the changed destination runs again.
  const ok = service.store.create({ ...failing, name: "Partial", nodes: fixed.nodes });
  const full = await run(ok, start([{ n: 1 }]));
  const changed = { ...ok, nodes: ok.nodes.map((entry) => (entry.name === "Check" ? { ...entry, notes: "x", parameters: { changed: true } } : entry)) };
  const partial = partialRunState(changed, "Check", service.executions.getData(full.executionId));
  assert.deepEqual(partial.stack.map((entry) => entry.node), ["Check"]);
  const again = await run(changed, { destinationNode: "Check", resume: partial });
  assert.equal(again.result.runData.Prepare[0].startTime, full.result.runData.Prepare[0].startTime);
  assert.ok(again.result.runData.Check[0].startTime >= full.result.runData.Check[0].startTime);
  // A changed ancestor makes it dirty: it runs again.
  const dirtyAncestor = { ...changed, nodes: changed.nodes.map((entry) => (entry.name === "Prepare" ? set("Prepare", "value", "={{ $json.n * 3 }}", [200, 0]) : entry)) };
  assert.deepEqual(partialRunState(dirtyAncestor, "Check", service.executions.getData(full.executionId)).stack.map((entry) => entry.node), ["Prepare"]);
  // No earlier run: from the trigger.
  assert.equal(partialRunState(changed, "Check", undefined), null);
});

test("a sub-workflow that waits parks its caller; its end resumes the caller with its result", async () => {
  const child = service.store.create({
    name: "Slow child",
    nodes: [
      node("Called", "pi.executeWorkflowTrigger"),
      node("Wait", "core.wait", { resume: "timeInterval", amount: 10, unit: "minutes" }, [200, 0]),
      set("Done", "childDone", "yes", [400, 0]),
    ],
    connections: connect([["Called", "Wait"], ["Wait", "Done"]]),
  });
  const parent = service.store.create({
    name: "Caller",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Call", "core.executeWorkflow", { workflowId: child.id, mode: "each" }, [200, 0]),
      set("After", "parentAfter", "={{ $json.childDone }}!", [400, 0]),
    ],
    connections: connect([["Start", "Call"], ["Call", "After"]]),
  });
  const { summary, executionId } = await run(parent, start([{ n: 1 }, { n: 2 }]));
  assert.equal(summary.status, "waiting");
  const state = service.manager.waitingState(executionId);
  const firstChild = state.request.subExecution;
  assert.ok(firstChild);
  assert.equal(service.executions.get(firstChild).status, "waiting");

  // The first child ends → the caller goes on and starts the second, which waits again.
  await service.manager.resume(firstChild, {}).done;
  const nextChild = () => {
    const pending = service.manager.waitingState(executionId)?.request.subExecution;
    return pending && pending !== firstChild ? pending : undefined;
  };
  for (let attempt = 0; attempt < 100 && !nextChild(); attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
  const secondChild = nextChild();
  assert.ok(secondChild && secondChild !== firstChild, "waiting for the second item's sub-workflow");
  await service.manager.resume(secondChild, {}).done;
  for (let attempt = 0; attempt < 100 && service.executions.get(executionId).status !== "success"; attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(service.executions.get(executionId).status, "success");
  const data = service.executions.getData(executionId);
  const after = data.runData.After.at(-1).data.main[0].map((item) => item.json);
  assert.deepEqual(after.map((json) => json.parentAfter), ["yes!", "yes!"]);
  assert.deepEqual(data.runData.Call.at(-1).data.main[0].map((item) => item.pairedItem), [{ item: 0 }, { item: 1 }]);
});
