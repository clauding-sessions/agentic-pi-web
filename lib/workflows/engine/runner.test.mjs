import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { runWorkflow } = await jiti.import("./runner.ts");
const { createBuiltinRegistry } = await jiti.import("../nodes/index.ts");
const { buildWorkflowFile } = await jiti.import("../schema.ts");
const { WorkflowError } = await jiti.import("../errors.ts");
const { validateWorkflow } = await jiti.import("../validate.ts");

function fake(name, execute, extra = {}) {
  return {
    apiVersion: 1, name, displayName: name, description: name, icon: "x", group: ["core"], versions: [1], defaultVersion: 1,
    inputs: [{ type: "main" }], outputs: [{ type: "main" }], properties: [], execute, ...extra,
  };
}

function registry(fakes = []) {
  const reg = createBuiltinRegistry();
  for (const definition of fakes) reg.register(definition, { namespace: "test", source: "plugin" });
  return reg;
}

let position = 0;
function node(name, type, parameters = {}, extra = {}) {
  position += 20;
  return { id: name, name, type, typeVersion: 1, position: [position, 0], parameters, ...extra };
}

/** connections: [from, to, outputIndex?, inputIndex?] */
function workflow(nodes, edges, settings = {}) {
  const connections = {};
  for (const [from, to, output = 0, input = 0] of edges) {
    connections[from] ??= { main: [] };
    while (connections[from].main.length <= output) connections[from].main.push([]);
    connections[from].main[output].push({ node: to, type: "main", index: input });
  }
  return buildWorkflowFile({ name: "Test", nodes, connections, settings });
}

async function run(wf, reg, options = {}) {
  const { done, runner } = runWorkflow({ executionId: "ex", workflow: wf, mode: "manual", registry: reg, ...options });
  return { result: await done, runner };
}

const out = (result, name, output = 0, runIndex = 0) => result.runData[name]?.[runIndex]?.data?.main?.[output]?.map((item) => item.json);
const setFields = (fields) => ({
  mode: "manual",
  includeOtherFields: true,
  assignments: {
    assignments: Object.entries(fields).map(([name, value]) => (Array.isArray(value)
      ? { name, type: value[1], value: value[0] }
      : { name, type: "string", value })),
  },
});

test("linear chain: trigger, set with expressions, no-op", async () => {
  const wf = workflow([
    node("Start", "pi.manualTrigger"),
    node("Set", "core.set", setFields({ greeting: "=Hello {{ $json.name ?? 'world' }}", n: ["={{ 1 + 2 }}", "number"] })),
    node("Done", "core.noOp"),
  ], [["Start", "Set"], ["Set", "Done"]]);
  const { result } = await run(wf, registry());
  assert.equal(result.status, "success");
  assert.deepEqual(out(result, "Done"), [{ greeting: "Hello world", n: 3 }]);
  assert.equal(result.lastNodeExecuted, "Done");
});

test("if routes items and runs branches depth-first in canvas order", async () => {
  const order = [];
  const trace = fake("trace", async (ctx) => { order.push(ctx.node.name); return [ctx.getInputData()]; });
  const items = [{ json: { n: 1 } }, { json: { n: 5 } }, { json: { n: 9 } }];
  const wf = workflow([
    node("Start", "pi.manualTrigger"),
    node("If", "core.if", { conditions: { combinator: "and", options: { typeValidation: "strict" }, conditions: [{ leftValue: "={{ $json.n }}", rightValue: 4, operator: { type: "number", operation: "gt" } }] } }),
    { ...node("Low", "test.trace"), position: [300, 200] },
    { ...node("High", "test.trace"), position: [300, 0] },
    { ...node("AfterHigh", "test.trace"), position: [500, 0] },
  ], [["Start", "If"], ["If", "High", 0], ["If", "Low", 1], ["High", "AfterHigh"]]);
  const { result } = await run(wf, registry([trace]), { triggerItems: items });
  assert.equal(result.status, "success");
  assert.deepEqual(out(result, "If", 0), [{ n: 5 }, { n: 9 }]);
  assert.deepEqual(out(result, "If", 1), [{ n: 1 }]);
  assert.deepEqual(order, ["High", "AfterHigh", "Low"]);
});

test("merge waits for both inputs and appends", async () => {
  const wf = workflow([
    node("Start", "pi.manualTrigger"),
    node("A", "core.set", setFields({ from: "a" })),
    node("B", "core.set", setFields({ from: "b" })),
    node("Merge", "core.merge", { mode: "append" }),
  ], [["Start", "A"], ["Start", "B"], ["A", "Merge", 0, 0], ["B", "Merge", 0, 1]]);
  const { result } = await run(wf, registry());
  assert.equal(result.status, "success");
  assert.deepEqual(out(result, "Merge"), [{ from: "a" }, { from: "b" }]);
  assert.equal(result.runData.Merge.length, 1);
});

test("merge with a missing input runs once the stack is empty", async () => {
  const wf = workflow([
    node("Start", "pi.manualTrigger"),
    node("If", "core.if", { conditions: { combinator: "and", conditions: [{ leftValue: "={{ $json.ok }}", operator: { type: "boolean", operation: "true" } }] } }),
    node("Merge", "core.merge", { mode: "append" }),
    node("Choose", "core.merge", { mode: "chooseBranch", chooseBranch: 2 }),
  ], [["Start", "If"], ["If", "Merge", 0, 0], ["If", "Merge", 1, 1], ["If", "Choose", 0, 0], ["If", "Choose", 1, 1]]);
  const { result } = await run(wf, registry(), { triggerItems: [{ json: { ok: true } }] });
  assert.equal(result.status, "success");
  assert.deepEqual(out(result, "Merge"), [{ ok: true }]);
  assert.deepEqual(out(result, "Choose"), []);
});

test("combine by matching fields", async () => {
  const left = fake("left", async () => [[{ json: { id: 1, a: "x" } }, { json: { id: 2, a: "y" } }]]);
  const right = fake("right", async () => [[{ json: { key: 2, b: "z" } }]]);
  const wf = workflow([
    node("Start", "pi.manualTrigger"), node("L", "test.left"), node("R", "test.right"),
    node("Merge", "core.merge", { mode: "combineByFields", fieldsToMatch: { values: [{ field1: "id", field2: "key" }] }, joinMode: "keepMatches" }),
  ], [["Start", "L"], ["Start", "R"], ["L", "Merge", 0, 0], ["R", "Merge", 0, 1]]);
  const { result } = await run(wf, registry([left, right]));
  assert.deepEqual(out(result, "Merge"), [{ id: 2, a: "y", key: 2, b: "z" }]);
});

test("paired items: $('Node').item follows links through if and set", async () => {
  const wf = workflow([
    node("Start", "pi.manualTrigger"),
    node("If", "core.if", { conditions: { combinator: "and", conditions: [{ leftValue: "={{ $json.n }}", rightValue: 1, operator: { type: "number", operation: "gt" } }] } }),
    node("Set", "core.set", setFields({ original: ["={{ $('Start').item.json.n }}", "number"], prev: "={{ $prevNode.name }}" })),
  ], [["Start", "If"], ["If", "Set", 0]]);
  const { result } = await run(wf, registry(), { triggerItems: [{ json: { n: 1 } }, { json: { n: 2 } }, { json: { n: 3 } }] });
  assert.equal(result.status, "success");
  assert.deepEqual(out(result, "Set").map((json) => json.original), [2, 3]);
  assert.equal(out(result, "Set")[0].prev, "If");
});

test("missing pairing makes $('Node').item fail with paired_item_unavailable, first() still works", async () => {
  const shrink = fake("shrink", async (ctx) => [ctx.getInputData().slice(0, 2).map((item) => ({ json: item.json }))]);
  const base = [node("Start", "pi.manualTrigger"), node("Shrink", "test.shrink")];
  const items = [{ json: { n: 1 } }, { json: { n: 2 } }, { json: { n: 3 } }];
  const failing = workflow([...base, node("Set", "core.set", setFields({ x: ["={{ $('Start').item.json.n }}", "number"] }))], [["Start", "Shrink"], ["Shrink", "Set"]]);
  const { result } = await run(failing, registry([shrink]), { triggerItems: items });
  assert.equal(result.status, "error");
  assert.equal(result.error.code, "paired_item_unavailable");
  assert.equal(result.error.node, "Set");
  const working = workflow([...base, node("Set", "core.set", setFields({ x: ["={{ $('Start').first().json.n }}", "number"] }))], [["Start", "Shrink"], ["Shrink", "Set"]]);
  const second = await run(working, registry([shrink]), { triggerItems: items });
  assert.equal(second.result.status, "success");
  assert.deepEqual(out(second.result, "Set").map((json) => json.x), [1, 1]);
});

test("onError: stopWorkflow, continueRegularOutput and continueErrorOutput with item errors", async () => {
  const perItem = fake("perItem", async (ctx) => {
    const ok = [];
    ctx.getInputData().forEach((item, index) => {
      if (item.json.bad) ctx.reportItemError(index, { name: "Error", message: `bad ${index}` });
      else ok.push({ json: item.json, pairedItem: { item: index } });
    });
    return [ok];
  });
  const items = [{ json: { bad: false } }, { json: { bad: true } }];
  const build = (onError) => workflow([node("Start", "pi.manualTrigger"), node("P", "test.perItem", {}, onError ? { onError } : {})], [["Start", "P"]]);

  const stop = await run(build(undefined), registry([perItem]), { triggerItems: items });
  assert.equal(stop.result.status, "error");
  assert.equal(stop.result.error.message, "bad 1");

  const regular = await run(build("continueRegularOutput"), registry([perItem]), { triggerItems: items });
  assert.equal(regular.result.status, "success");
  assert.deepEqual(out(regular.result, "P"), [{ bad: false }, { error: "bad 1" }]);

  const errorOutput = await run(build("continueErrorOutput"), registry([perItem]), { triggerItems: items });
  assert.deepEqual(out(errorOutput.result, "P", 0), [{ bad: false }]);
  assert.deepEqual(out(errorOutput.result, "P", 1), [{ bad: true, error: "bad 1" }]);
});

test("a throwing node under continueErrorOutput sends its items to the Error output", async () => {
  const boom = fake("boom", async () => { throw new Error("kaputt"); });
  const after = fake("after", async (ctx) => [ctx.getInputData()]);
  const wf = workflow([node("Start", "pi.manualTrigger"), node("B", "test.boom", {}, { onError: "continueErrorOutput" }), node("Handler", "test.after")], [["Start", "B"], ["B", "Handler", 1]]);
  const { result } = await run(wf, registry([boom, after]));
  assert.equal(result.status, "success");
  assert.deepEqual(out(result, "Handler"), [{ error: "kaputt" }]);
});

test("retry on fail with backoff; non-retryable errors are not retried", async () => {
  let calls = 0;
  const flaky = fake("flaky", async (ctx) => { calls += 1; if (calls < 3) throw new Error("flaky"); return [ctx.getInputData()]; });
  const wf = workflow([node("Start", "pi.manualTrigger"), node("F", "test.flaky", {}, { retryOnFail: true, maxTries: 3, waitBetweenTries: 1 })], [["Start", "F"]]);
  const { result } = await run(wf, registry([flaky]));
  assert.equal(result.status, "success");
  assert.equal(calls, 3);
  assert.equal(result.runData.F[0].metadata.tries, 3);

  let strictCalls = 0;
  const invalid = fake("invalid", async () => { strictCalls += 1; throw new WorkflowError("invalid_parameter", "nope"); });
  const wf2 = workflow([node("Start", "pi.manualTrigger"), node("I", "test.invalid", {}, { retryOnFail: true, maxTries: 5, waitBetweenTries: 1 })], [["Start", "I"]]);
  const second = await run(wf2, registry([invalid]));
  assert.equal(second.result.status, "error");
  assert.equal(strictCalls, 1);
});

test("stop cancels a running node through its signal", async () => {
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  const waits = fake("waits", (ctx) => new Promise((_resolve, reject) => {
    started();
    ctx.signal.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  const wf = workflow([node("Start", "pi.manualTrigger"), node("W", "test.waits")], [["Start", "W"]]);
  const { runner, done } = runWorkflow({ executionId: "ex", workflow: wf, mode: "manual", registry: registry([waits]) });
  await startedPromise;
  runner.abort(new WorkflowError("canceled", "Stopped by user"));
  const result = await done;
  assert.equal(result.status, "canceled");
  assert.equal(result.runData.W[0].executionStatus, "canceled");
});

test("a node that ignores the abort is given up after the grace period", async () => {
  const stubborn = fake("stubborn", () => new Promise(() => {}));
  const wf = workflow([node("Start", "pi.manualTrigger"), node("S", "test.stubborn")], [["Start", "S"]]);
  const controller = new AbortController();
  const { done } = runWorkflow({ executionId: "ex", workflow: wf, mode: "manual", registry: registry([stubborn]), signal: controller.signal, limits: { abortGraceMs: 30 } });
  setTimeout(() => controller.abort(), 10);
  const result = await done;
  assert.equal(result.status, "canceled");
});

test("execution timeout cancels", async () => {
  const waits = fake("waits", (ctx) => new Promise((_resolve, reject) => ctx.signal.addEventListener("abort", () => reject(new Error("x")))));
  const wf = workflow([node("Start", "pi.manualTrigger"), node("W", "test.waits")], [["Start", "W"]]);
  const { result } = await run(wf, registry([waits]), { limits: { executionTimeout: 0.05 } });
  assert.equal(result.status, "canceled");
  assert.equal(result.error.code, "timeout");
});

test("workflow budget ends the execution with error budget_exceeded", async () => {
  const spender = fake("spender", async (ctx) => {
    ctx.addCost({ costUsd: 0.6, tokens: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    ctx.addCost({ costUsd: 0.6, tokens: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 } });
    return [ctx.getInputData()];
  });
  const wf = workflow([node("Start", "pi.manualTrigger"), node("S", "test.spender"), node("Next", "core.noOp")], [["Start", "S"], ["S", "Next"]]);
  const { result } = await run(wf, registry([spender]), { limits: { budget: { maxCostUsd: 1 } } });
  assert.equal(result.status, "error");
  assert.equal(result.error.code, "budget_exceeded");
  assert.equal(result.runData.Next, undefined);
  assert.ok(Math.abs(result.costUsd - 1.2) < 1e-9);
});

test("a loop is stopped by loop_limit_exceeded and runIndex counts", async () => {
  const wf = workflow([node("Start", "pi.manualTrigger"), node("A", "core.noOp"), node("B", "core.noOp")], [["Start", "A"], ["A", "B"], ["B", "A"]]);
  const { result } = await run(wf, registry(), { limits: { maxRunsPerNode: 5 } });
  assert.equal(result.status, "error");
  assert.equal(result.error.code, "loop_limit_exceeded");
  assert.equal(result.runData.A.length, 6);
});

test("disabled nodes pass items, alwaysOutputData and executeOnce", async () => {
  const empty = fake("empty", async () => [[]]);
  const count = fake("count", async (ctx) => [[{ json: { count: ctx.getInputData().length } }]]);
  const wf = workflow([
    node("Start", "pi.manualTrigger"),
    node("Off", "core.set", setFields({ changed: "yes" }), { disabled: true }),
    node("Empty", "test.empty", {}, { alwaysOutputData: true }),
    node("Once", "test.count", {}, { executeOnce: true }),
  ], [["Start", "Off"], ["Off", "Empty"], ["Empty", "Once"]]);
  const { result } = await run(wf, registry([empty, count]), { triggerItems: [{ json: { a: 1 } }, { json: { a: 2 } }] });
  assert.equal(result.status, "success");
  assert.deepEqual(out(result, "Off"), [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(out(result, "Empty"), [{}]);
  assert.deepEqual(out(result, "Once"), [{ count: 1 }]);
});

test("pin data replaces a node's output in manual mode only", async () => {
  let ran = 0;
  const live = fake("live", async () => { ran += 1; return [[{ json: { live: true } }]]; });
  const wf = workflow([node("Start", "pi.manualTrigger"), node("L", "test.live")], [["Start", "L"]]);
  const pinData = { L: [{ json: { pinned: true } }] };
  const manual = await run(wf, registry([live]), { pinData });
  assert.deepEqual(out(manual.result, "L"), [{ pinned: true }]);
  assert.equal(ran, 0);
  const trigger = await run(wf, registry([live]), { pinData, mode: "trigger" });
  assert.deepEqual(out(trigger.result, "L"), [{ live: true }]);
});

test("events are emitted for every node", async () => {
  const events = [];
  const wf = workflow([node("Start", "pi.manualTrigger"), node("N", "core.noOp")], [["Start", "N"]]);
  await run(wf, registry(), { hooks: { onEvent: (event) => events.push(`${event.type}:${event.node ?? ""}`) } });
  assert.deepEqual(events, ["node_started:Start", "node_finished:Start", "node_started:N", "node_finished:N"]);
});

test("validation reports semantic issues", () => {
  const reg = registry();
  const wf = workflow([
    node("Set", "core.set", { mode: "manual", assignments: { assignments: [{ name: "x", type: "string", value: "={{ 1 + }}" }] } }),
    node("Set", "core.noOp"),
    node("Ghost", "test.ghost"),
  ], [["Set", "Missing"]]);
  const codes = validateWorkflow(wf, reg).map((issue) => issue.code).sort();
  assert.deepEqual(codes, ["dangling_connection", "duplicate_node_name", "expression_syntax", "no_trigger", "unknown_node_type"]);

  const ok = workflow([node("Start", "pi.manualTrigger"), node("N", "core.noOp"), node("Lonely", "core.noOp")], [["Start", "N"]]);
  assert.deepEqual(validateWorkflow(ok, reg).map((issue) => `${issue.code}:${issue.nodeName}`), ["unreachable_node:Lonely"]);
});
