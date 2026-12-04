import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// The engine's node types and conditions come from @pi2web/workflows (packages/workflows), which the
// page reads over /api/workflows/node-types.

const jiti = createJiti(import.meta.url, { interopDefault: true });
const ops = await jiti.import("./editor-ops.ts");
const { EditorStore, HISTORY_LIMIT } = await jiti.import("./editor-store.ts");
const { copyFragment, parseFragment, pasteFragment } = await jiti.import("./clipboard.ts");
const { tidyUpPositions } = await jiti.import("./layout.ts");
const { reduceRunEvent, runViewFromRunData, edgeItemCount, EMPTY_RUN_VIEW } = await jiti.import("./run-state.ts");
const { schemaOf, tableColumns, childPath } = await jiti.import("./data-view.ts");
const { searchNodeTypes, defaultNodeName, categoryOf } = await jiti.import("./node-search.ts");
const { resolveNodePorts, outputLabel } = await jiti.import("./ports.ts");
const { createBuiltinRegistry } = await jiti.import("../../../../workflows/src/nodes/index.ts");

function node(name, type = "core.set", position = [0, 0], parameters = {}) {
  return { id: `id-${name}`, name, type, typeVersion: 1, position, parameters };
}

function workflow(nodes = [], connections = {}) {
  return {
    schemaVersion: 1, id: "w", name: "W", active: false, nodes, connections, settings: {}, staticData: {},
    pinData: {}, tags: [], versionId: "v1", createdAt: "", updatedAt: "", meta: {},
  };
}

const chain = () => {
  let w = workflow([node("Start", "pi.manualTrigger"), node("Set", "core.set", [200, 0]), node("If", "core.if", [400, 0])]);
  w = ops.connect(w, { source: "Start", sourceOutput: 0, target: "Set", targetInput: 0 });
  w = ops.connect(w, { source: "Set", sourceOutput: 0, target: "If", targetInput: 0 });
  return w;
};

test("addNode snaps to the grid and makes names unique", () => {
  const base = workflow([node("Set")]);
  const { node: added } = ops.addNode(base, { type: "core.set", typeVersion: 1, name: "Set", position: [33, 47] });
  assert.equal(added.name, "Set1");
  assert.deepEqual(added.position, [40, 40]);
  assert.equal(base.nodes.length, 1, "input untouched");
  assert.equal(ops.uniqueNodeName("Set1", ["Set1", "Set2"]), "Set3");
});

test("connect, disconnect and removeNodes keep connections tidy", () => {
  let w = chain();
  assert.deepEqual(w.connections.Start.main, [[{ node: "Set", type: "main", index: 0 }]]);
  assert.equal(ops.connect(w, { source: "Start", sourceOutput: 0, target: "Set", targetInput: 0 }), w, "duplicate ignored");
  w = ops.connect(w, { source: "If", sourceOutput: 1, target: "Set", targetInput: 0 });
  assert.deepEqual(w.connections.If.main, [[], [{ node: "Set", type: "main", index: 0 }]]);
  w = ops.disconnect(w, { source: "If", sourceOutput: 1, target: "Set", targetInput: 0 });
  assert.equal(w.connections.If, undefined);
  w = { ...w, pinData: { Set: [{ json: { a: 1 } }] } };
  w = ops.removeNodes(w, ["Set"]);
  assert.deepEqual(w.nodes.map((n) => n.name), ["Start", "If"]);
  assert.deepEqual(w.connections, {});
  assert.deepEqual(w.pinData, {});
});

test("renameNode rewrites connections, pin data and expression references", () => {
  let w = chain();
  w = ops.setParameter(w, "If", "value", "={{ $('Set').item.json.x }} and {{ $node[\"Set\"].json.y }}");
  w = { ...w, pinData: { Set: [{ json: {} }] } };
  const { workflow: renamed, name } = ops.renameNode(w, "Set", "Prepare");
  assert.equal(name, "Prepare");
  assert.ok(renamed.nodes.some((n) => n.name === "Prepare"));
  assert.deepEqual(renamed.connections.Start.main[0][0].node, "Prepare");
  assert.ok(renamed.connections.Prepare);
  assert.equal(renamed.nodes.find((n) => n.name === "If").parameters.value, "={{ $('Prepare').item.json.x }} and {{ $node[\"Prepare\"].json.y }}");
  assert.ok(renamed.pinData.Prepare);
  assert.equal(ops.renameNode(renamed, "Prepare", "If").name, "If1", "collision gets a number");
});

test("insertOnConnection splits an edge", () => {
  let w = chain();
  w = ops.addNode(w, { type: "core.noOp", typeVersion: 1, name: "Noop", position: [300, 100] }).workflow;
  w = ops.insertOnConnection(w, { source: "Set", sourceOutput: 0, target: "If", targetInput: 0 }, "Noop");
  assert.deepEqual(w.connections.Set.main[0].map((c) => c.node), ["Noop"]);
  assert.deepEqual(w.connections.Noop.main[0].map((c) => c.node), ["If"]);
});

test("store: undo and redo restore workflow and selection", () => {
  const store = new EditorStore(chain());
  assert.equal(store.getSnapshot().dirty, false);
  store.select(["Set"]);
  store.apply("removeNodes", (w) => ops.removeNodes(w, ["Set"]));
  assert.equal(store.getSnapshot().dirty, true);
  assert.deepEqual(store.getSnapshot().selection, []);
  assert.equal(store.undo(), true);
  assert.ok(store.getSnapshot().workflow.nodes.some((n) => n.name === "Set"));
  assert.deepEqual(store.getSnapshot().selection, ["Set"]);
  assert.equal(store.getSnapshot().dirty, false);
  assert.equal(store.redo(), true);
  assert.equal(store.getSnapshot().workflow.nodes.length, 2);
  assert.equal(store.getSnapshot().canRedo, false);
});

test("store: typing in one field within 500 ms is one undo step; no-ops record nothing", () => {
  let now = 1000;
  const store = new EditorStore(chain(), () => now);
  for (const text of ["a", "ab", "abc"]) {
    store.apply("updateParameters", (w) => ops.setParameter(w, "Set", "x", text), { coalesceKey: "Set:x" });
    now += 200;
  }
  now += 1000;
  store.apply("updateParameters", (w) => ops.setParameter(w, "Set", "x", "abcd"), { coalesceKey: "Set:x" });
  assert.equal(store.apply("moveNodes", (w) => w), false);
  store.undo();
  assert.equal(store.getSnapshot().workflow.nodes.find((n) => n.name === "Set").parameters.x, "abc");
  store.undo();
  assert.equal(store.getSnapshot().workflow.nodes.find((n) => n.name === "Set").parameters.x, undefined);
  assert.equal(store.getSnapshot().canUndo, false);
});

test("store: history keeps 100 steps; markSaved keeps edits made during the save", () => {
  const store = new EditorStore(chain());
  for (let index = 0; index < HISTORY_LIMIT + 20; index += 1) {
    store.apply("moveNodes", (w) => ops.moveNodes(w, { Set: [index * 20 + 20, 0] }));
  }
  let undone = 0;
  while (store.undo()) undone += 1;
  assert.equal(undone, HISTORY_LIMIT);

  const fresh = new EditorStore(chain());
  fresh.apply("moveNodes", (w) => ops.moveNodes(w, { Set: [600, 0] }));
  const sent = fresh.getSnapshot().workflow;
  fresh.apply("moveNodes", (w) => ops.moveNodes(w, { If: [800, 0] }));
  fresh.markSaved({ ...sent, versionId: "v2" });
  assert.equal(fresh.getSnapshot().workflow.versionId, "v2");
  assert.equal(fresh.getSnapshot().dirty, true, "the later move is still unsaved");
  assert.deepEqual(fresh.getSnapshot().workflow.nodes.find((n) => n.name === "If").position, [800, 0]);
});

test("clipboard: copy keeps inner connections; paste renames, re-ids and rewrites references", () => {
  let w = chain();
  w = ops.setParameter(w, "If", "v", "={{ $('Set').item.json.a }}");
  w = { ...w, pinData: { Set: [{ json: { a: 1 } }] } };
  const fragment = copyFragment(w, ["Set", "If"]);
  assert.deepEqual(Object.keys(fragment.connections), ["Set"]);
  const parsed = parseFragment(JSON.stringify(fragment));
  assert.ok(parsed);
  const { workflow: pasted, names } = pasteFragment(w, parsed, [1000, 500]);
  assert.deepEqual(names, ["Set1", "If1"]);
  const set1 = pasted.nodes.find((n) => n.name === "Set1");
  const if1 = pasted.nodes.find((n) => n.name === "If1");
  assert.notEqual(set1.id, "id-Set");
  assert.deepEqual(set1.position, [1000, 500]);
  assert.deepEqual(if1.position, [1200, 500]);
  assert.equal(if1.parameters.v, "={{ $('Set1').item.json.a }}");
  assert.deepEqual(pasted.connections.Set1.main[0].map((c) => c.node), ["If1"]);
  assert.ok(pasted.pinData.Set1);
  assert.equal(parseFragment("not json"), null);
  assert.equal(parseFragment("{\"foo\":1}"), null);
});

test("clipboard: credentials without a match here are dropped and reported", () => {
  const w = workflow([{ ...node("Http"), credentials: { httpHeaderAuth: { id: "c1", name: "Key" } } }]);
  const result = pasteFragment(workflow(), copyFragment(w, ["Http"]));
  assert.equal(result.workflow.nodes[0].credentials, undefined);
  assert.deepEqual(result.droppedCredentials, ["Http"]);
  const kept = pasteFragment(workflow(), copyFragment(w, ["Http"]), undefined, new Set(["c1"]));
  assert.ok(kept.workflow.nodes[0].credentials);
});

test("tidy up: columns by longest path, branches stacked, loops do not hang", () => {
  let w = workflow([
    node("Start", "pi.manualTrigger", [500, 500]),
    node("A", "core.set", [0, 0]),
    node("If", "core.if", [0, 300]),
    node("T", "core.set", [0, 600]),
    node("F", "core.set", [0, 900]),
    node("End", "core.noOp", [0, 1200]),
  ]);
  for (const [source, sourceOutput, target] of [["Start", 0, "A"], ["A", 0, "If"], ["If", 0, "T"], ["If", 1, "F"], ["T", 0, "End"], ["F", 0, "End"], ["End", 0, "A"]]) {
    w = ops.connect(w, { source, sourceOutput, target, targetInput: 0 });
  }
  const positions = tidyUpPositions(w, () => ({ width: 100, height: 100 }), [0, 0]);
  const x = (name) => positions[name][0];
  const y = (name) => positions[name][1];
  assert.ok(x("Start") < x("A") && x("A") < x("If") && x("If") < x("T") && x("T") < x("End"));
  assert.equal(x("T"), x("F"));
  assert.ok(y("T") < y("F"), "true branch above false");
  for (const [px, py] of Object.values(positions)) assert.ok(px % 20 === 0 && py % 20 === 0);
});

test("tidy up: sub-nodes line up under their root", () => {
  const w = workflow([node("Agent", "pi.agent"), node("Model", "pi.model", [900, 900])], {
    Model: { ai_model: [[{ node: "Agent", type: "ai_model", index: 0 }]] },
  });
  const positions = tidyUpPositions(w, (name) => (name === "Agent" ? { width: 240, height: 100 } : { width: 70, height: 70 }), [0, 0]);
  assert.ok(positions.Model[1] > positions.Agent[1] + 100);
});

test("run view: live events and stored run data", () => {
  let view = reduceRunEvent(EMPTY_RUN_VIEW, { type: "execution_started", executionId: "e1", workflowId: "w", mode: "manual", startedAt: "" });
  view = reduceRunEvent(view, { type: "node_started", executionId: "e1", workflowId: "w", node: "Set", runIndex: 0, startedAt: 0 });
  assert.equal(view.nodes.Set.status, "running");
  assert.equal(edgeItemCount(view, "Set", 0), undefined);
  view = reduceRunEvent(view, { type: "node_finished", executionId: "e1", workflowId: "w", node: "Set", runIndex: 0, status: "success", itemCounts: [3], executionTime: 5 });
  view = reduceRunEvent(view, { type: "node_started", executionId: "e1", workflowId: "w", node: "If", runIndex: 0, startedAt: 0 });
  assert.equal(reduceRunEvent(view, { type: "node_started", executionId: "other", workflowId: "w", node: "X", runIndex: 0, startedAt: 0 }), view);
  view = reduceRunEvent(view, { type: "execution_finished", executionId: "e1", workflowId: "w", status: "canceled", stoppedAt: "", costUsd: 0 });
  assert.equal(view.nodes.If.status, "canceled");
  assert.equal(edgeItemCount(view, "Set", 0), 3);

  const stored = runViewFromRunData({ If: [{ startTime: 0, executionTime: 1, executionStatus: "success", source: [], data: { main: [[{ json: {} }], []] } }] }, "success", "e2");
  assert.deepEqual(stored.nodes.If.itemCounts, [1, 0]);
});

test("schema and table views", () => {
  const items = [{ json: { name: "a", n: 1, address: { city: "X" }, tags: [{ id: 1 }], "odd key": true } }, { json: { name: "b", extra: null } }];
  const schema = schemaOf(items);
  assert.deepEqual(schema.map((f) => f.key), ["name", "n", "address", "tags", "odd key", "extra"]);
  assert.equal(schema[2].children[0].path, "address.city");
  assert.equal(schema[3].children[0].path, "tags[0].id");
  assert.equal(schema[4].path, "[\"odd key\"]");
  assert.equal(schema[5].kind, "null");
  assert.deepEqual(tableColumns(items), ["name", "n", "address", "tags", "odd key", "extra"]);
  assert.equal(childPath("a", 2), "a[2]");
});

test("node search, names and categories over the built-in catalog", () => {
  const types = createBuiltinRegistry().describe();
  assert.equal(searchNodeTypes("edit", types)[0].type, "core.set");
  assert.equal(searchNodeTypes("condition", types)[0].type, "core.if");
  assert.equal(searchNodeTypes("agent", types)[0].type, "pi.agent");
  assert.ok(!searchNodeTypes("", types, (t) => !t.isTrigger).some((t) => t.isTrigger));
  const set = types.find((t) => t.type === "core.set");
  assert.equal(defaultNodeName(set), "Edit Fields");
  assert.equal(defaultNodeName(types.find((t) => t.type === "core.noOp")), "No Operation");
  assert.equal(categoryOf(types.find((t) => t.type === "pi.manualTrigger")), "trigger");
});

test("ports: named outputs, error output, dynamic ports from the server", () => {
  const types = createBuiltinRegistry().describe();
  const ifType = types.find((t) => t.type === "core.if");
  const ports = resolveNodePorts({ name: "If" }, ifType);
  assert.equal(outputLabel(ports, 0), "true");
  const withError = resolveNodePorts({ name: "If", onError: "continueErrorOutput" }, ifType);
  assert.equal(withError.outputs.length, 3);
  assert.equal(outputLabel(withError, 2), "Error");
  const merge = types.find((t) => t.type === "core.merge");
  assert.equal(merge.dynamicPorts, true);
  const server = { Merge: { inputs: [{ type: "main" }, { type: "main" }, { type: "main" }], outputs: [{ type: "main" }], outputNames: [] } };
  assert.equal(resolveNodePorts({ name: "Merge" }, merge, server).inputs.length, 3);
  assert.equal(resolveNodePorts({ name: "X" }, undefined).inputs.length, 1);
});

test("run view follows a rename", async () => {
  const { renameInRun } = await jiti.import("./run-state.ts");
  const run = { view: { nodes: { Set: { status: "success", itemCounts: [1], runs: 1 } } }, detail: { runData: { Set: [] } } };
  const renamed = renameInRun(run, "Set", "Prepare");
  assert.ok(renamed.view.nodes.Prepare && !renamed.view.nodes.Set);
  assert.ok(renamed.detail.runData.Prepare);
});

test("shortcuts: the table of 09 §3.4", async () => {
  const { editorActionFor } = await jiti.import("./shortcuts.ts");
  const key = (k, mods = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });
  const cases = [
    [key("Tab"), "openCreator"], [key("n"), "openCreator"], [key("Enter", { ctrlKey: true }), "executeWorkflow"],
    [key("Enter", { shiftKey: true }), "executeStep"], [key("s", { metaKey: true }), "save"], [key("Enter"), "openNdv"],
    [key("F2"), "rename"], [key("d"), "toggleDisabled"], [key("p"), "togglePin"], [key("S", { shiftKey: true }), "addSticky"],
    [key("a", { ctrlKey: true }), "selectAll"], [key("c", { ctrlKey: true }), "copy"], [key("x", { ctrlKey: true }), "cut"],
    [key("v", { ctrlKey: true }), "paste"], [key("d", { ctrlKey: true }), "duplicate"], [key("z", { ctrlKey: true }), "undo"],
    [key("Z", { ctrlKey: true, shiftKey: true }), "redo"], [key("y", { ctrlKey: true }), "redo"], [key("Delete"), "delete"],
    [key("Backspace"), "delete"], [key("1"), "zoomFit"], [key("0"), "zoomReset"], [key("+"), "zoomIn"], [key("-"), "zoomOut"],
    [{ ...key("†", { shiftKey: true, altKey: true }), code: "KeyT" }, "tidyUp"], [key("ArrowRight"), "selectRight"],
    [key("Escape"), "escape"], [key("?", { shiftKey: true }), "help"],
  ];
  for (const [event, action] of cases) assert.equal(editorActionFor(event, false), action, JSON.stringify(event));
  assert.equal(editorActionFor(key("d"), true), null, "typing a letter in a field is no shortcut");
  assert.equal(editorActionFor(key("s", { ctrlKey: true }), true), "save");
  assert.equal(editorActionFor(key("Enter", { ctrlKey: true }), true), "executeWorkflow");
});

test("the filter editor offers exactly the engine's operations", async () => {
  const { OPERATIONS } = await jiti.import("../../../../workflows/src/nodes/conditions.ts");
  const source = (await import("node:fs")).readFileSync(new URL("../../../components/workflows/parameters/FilterEditor.tsx", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("FILTER_OPERATIONS"), source.indexOf("};", source.indexOf("FILTER_OPERATIONS")));
  for (const [type, operations] of Object.entries(OPERATIONS)) {
    const line = block.split("\n").find((entry) => entry.trim().startsWith(`${type}:`));
    assert.ok(line, type);
    assert.deepEqual(JSON.parse(line.slice(line.indexOf("["), line.lastIndexOf("]") + 1)), [...operations]);
  }
});

test("every workflow text exists in all three languages with the same placeholders", async () => {
  const { workflowMessagesEn } = await jiti.import("./messages/en.ts");
  const { workflowMessagesZhCN } = await jiti.import("./messages/zh-CN.ts");
  const { workflowMessagesZhTW } = await jiti.import("./messages/zh-TW.ts");
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const other of [workflowMessagesZhCN, workflowMessagesZhTW]) {
    assert.deepEqual(Object.keys(other).sort(), Object.keys(workflowMessagesEn).sort());
    for (const [key, text] of Object.entries(workflowMessagesEn)) assert.deepEqual(placeholders(other[key]), placeholders(text), key);
  }
  const fs = await import("node:fs");
  const path = await import("node:path");
  const root = new URL("../../../components/workflows/", import.meta.url).pathname;
  const files = fs.readdirSync(root, { recursive: true }).filter((file) => String(file).endsWith(".tsx") || String(file).endsWith(".ts"));
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, String(file)), "utf8");
    for (const match of text.matchAll(/t\("(workflows\.[\w.]+)"/g)) assert.ok(match[1] in workflowMessagesEn, `${file}: ${match[1]}`);
  }
});

test("the run view follows renames found by node id, an undo's and a swap included", async () => {
  const { renamesBetween, renameAllInRun } = await jiti.import("./run-state.ts");
  const before = [{ id: "1", name: "A" }, { id: "2", name: "B" }, { id: "3", name: "C" }];
  assert.deepEqual(renamesBetween(before, [{ id: "1", name: "A" }, { id: "2", name: "B2" }, { id: "3", name: "C" }]), [["B", "B2"]]);
  const swapped = [{ id: "1", name: "B" }, { id: "2", name: "A" }, { id: "3", name: "C" }];
  const run = { view: { ...EMPTY_RUN_VIEW, nodes: { A: { status: "success", itemCounts: [1] }, B: { status: "error", itemCounts: [] } } }, detail: { runData: { A: ["a"], B: ["b"] } } };
  const next = renameAllInRun(run, renamesBetween(before, swapped));
  assert.equal(next.view.nodes.B.status, "success");
  assert.equal(next.view.nodes.A.status, "error");
  assert.deepEqual(next.detail.runData, { B: ["a"], A: ["b"] });
});

test("NDV data helpers: JSON tokens, the virtual range, items linked by pairedItem", async () => {
  const { jsonTokens, visibleRange, pairedIndexes, isLinkedRow } = await jiti.import("./data-view.ts");
  const text = JSON.stringify([{ name: "Ada \"L\"", n: -1.5e3, ok: true, none: null }], null, 2);
  const tokens = jsonTokens(text);
  assert.equal(tokens.map((token) => token.text).join(""), text, "nothing lost");
  assert.deepEqual(tokens.filter((token) => token.kind === "key").map((token) => token.text), ['"name"', '"n"', '"ok"', '"none"']);
  assert.deepEqual(tokens.filter((token) => token.kind === "string").map((token) => token.text), ['"Ada \\"L\\""']);
  assert.deepEqual(tokens.filter((token) => ["number", "boolean", "null"].includes(token.kind)).map((token) => token.kind), ["number", "boolean", "null"]);
  assert.deepEqual(visibleRange(0, 280, 28, 10_000, 5), [0, 15]);
  assert.deepEqual(visibleRange(28 * 1000, 280, 28, 10_000, 5), [995, 1015]);
  assert.deepEqual(visibleRange(0, 280, 28, 3, 5), [0, 3]);
  assert.deepEqual(pairedIndexes({ pairedItem: [{ item: 0 }, { item: 2, input: 1 }, 3] }), [0, 3]);
  const hovered = { side: "output", index: 1, paired: [2] };
  assert.equal(isLinkedRow("input", 2, {}, hovered), true);
  assert.equal(isLinkedRow("input", 1, {}, hovered), false);
  assert.equal(isLinkedRow("output", 0, { pairedItem: { item: 4 } }, { side: "input", index: 4, paired: [] }), true);
});

test("expression colours and the Code node's error line", async () => {
  const { expressionTokens, codeErrorLine } = await jiti.import("./expression-highlight.ts");
  const template = "Hi {{ $json.name.toUpperCase() + 'x' }} and {{ 42 > 3 ? true : null }}";
  const tokens = expressionTokens(template);
  assert.equal(tokens.map((token) => token.text).join(""), template, "nothing lost");
  const kinds = (kind) => tokens.filter((token) => token.kind === kind).map((token) => token.text);
  assert.deepEqual(kinds("brace"), ["{{", "}}", "{{", "}}"]);
  assert.deepEqual(kinds("variable"), ["$json"]);
  assert.deepEqual(kinds("property"), ["name", "toUpperCase"]);
  assert.deepEqual(kinds("string"), ["'x'"]);
  assert.deepEqual(kinds("number"), ["42", "3"]);
  assert.deepEqual(kinds("keyword"), ["true", "null"]);
  assert.equal(expressionTokens("open {{ $json.a").map((token) => token.text).join(""), "open {{ $json.a");
  assert.equal(codeErrorLine({ message: "boom [line 3]" }), 3);
  assert.equal(codeErrorLine({ message: "invalid syntax (line 7)" }), 7);
  assert.equal(codeErrorLine({ message: "Unexpected token", description: "Code:12\n  const = 1;\n        ^" }), 12);
  assert.equal(codeErrorLine({ message: "nothing" }), undefined);
});

test("Code node suggestions: globals, $input members, node names, Python names", async () => {
  const { completeCode } = await jiti.import("./code-complete.ts");
  const at = (text) => [text, text.length];
  let result = completeCode(...at("const a = $in"), "javascript", []);
  assert.deepEqual(result.options.map((option) => option.label), ["$input"]);
  assert.equal(result.from, 10);
  result = completeCode(...at("$input.f"), "javascript", []);
  assert.deepEqual(result.options.map((option) => option.label), ["first()"]);
  result = completeCode(...at("$('Ed"), "javascript", ["Edit Fields", "Start"]);
  assert.deepEqual(result.options.map((option) => option.apply), ["Edit Fields"]);
  result = completeCode(...at("$('Start')."), "javascript", ["Start"]);
  assert.ok(result.options.some((option) => option.label === "all()"));
  result = completeCode(...at("$input.first()."), "javascript", []);
  assert.deepEqual(result.options.map((option) => option.label), ["json", "binary"]);
  result = completeCode(...at("for item in _in"), "python", []);
  assert.deepEqual(result.options.map((option) => option.label), ["_input"]);
  assert.equal(completeCode(...at("const x = 1"), "javascript", []), null);
});
