import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// The editor's pure parts: where a new node goes, arrow-key selection, webhook addresses, the
// version preview, the shortcut gates and the editor's paths.

const jiti = createJiti(import.meta.url, { interopDefault: true, tsconfigPaths: true });
const { newNodePosition, projectFolderParameters, shiftRightOf, firstNode, neighbourIn, INSERT_SHIFT } = await jiti.import("./node-placement.ts");
const { webhookAddress } = await jiti.import("./webhook-address.ts");
const { versionPreview } = await jiti.import("./preview.ts");
const { allowedWhilePreviewing, reachesCanvas } = await jiti.import("./shortcuts.ts");
const { editorPath, contextMenuPosition, workflowFileName, errorBanner } = await jiti.import("./editor-ui.ts");
const { rememberCopiedFragment, lastCopiedFragment } = await jiti.import("./clipboard.ts");

function node(name, position = [0, 0], extra = {}) {
  return { id: `id-${name}`, name, type: "core.set", typeVersion: 1, position, parameters: {}, ...extra };
}

function workflow(nodes = [], connections = {}) {
  return {
    schemaVersion: 1, id: "w", name: "W", active: false, nodes, connections, settings: {}, staticData: {},
    pinData: {}, tags: [], versionId: "v1", createdAt: "", updatedAt: "", meta: {},
  };
}

const main = (...targets) => ({ main: [targets.map((target) => ({ node: target, type: "main", index: 0 }))] });
const box = () => ({ width: 100, height: 100 });

test("a new node follows its output, sits between a connection's ends, or goes below its agent", () => {
  const flow = workflow([node("A", [0, 0]), node("B", [400, 200]), node("Agent", [1000, 0]), node("Model", [0, 0])], {
    A: main("B"),
    Model: { ai_languageModel: [[{ node: "Agent", type: "ai_languageModel", index: 0 }]] },
  });
  // Output 0 of a node with two outputs: right of the box, half a row up.
  assert.deepEqual(newNodePosition(flow, { mode: "action", from: { node: "A", output: 0 } }, [9, 9], box, () => 2), [220, -70]);
  assert.deepEqual(newNodePosition(flow, { mode: "action", edge: { source: "A", sourceOutput: 0, target: "B", targetInput: 0 } }, [9, 9], box, () => 1), [200, 160]);
  // One sub-node is there already: the next one goes one column right.
  assert.deepEqual(newNodePosition(flow, { mode: "action", subnode: { agent: "Agent", port: "ai_tool" } }, [9, 9], box, () => 1), [1100, 200]);
  assert.deepEqual(newNodePosition(flow, { mode: "all", at: [5, 6] }, [9, 9], box, () => 1), [5, 6]);
  assert.deepEqual(newNodePosition(flow, { mode: "all" }, [9, 9], box, () => 1), [9, 9]);
});

test("a project's folder fills only empty folder fields; an insert makes room to its right", () => {
  const type = { properties: [
    { name: "cwd", type: "string", typeOptions: { loadOptionsMethod: "projects" } },
    { name: "repo", type: "string", default: "/x", typeOptions: { loadOptionsMethod: "projects" } },
    { name: "other", type: "string" },
  ] };
  assert.deepEqual(projectFolderParameters(type, "/p"), { cwd: "/p" });
  assert.deepEqual(projectFolderParameters(type, undefined), {});
  const flow = workflow([node("A", [0, 0]), node("New", [200, 0]), node("B", [200, 50]), node("C", [400, 0])]);
  assert.deepEqual(shiftRightOf(flow, "New", 200), { B: [200 + INSERT_SHIFT, 50], C: [400 + INSERT_SHIFT, 0] });
});

test("arrow keys follow main connections and step through siblings; sticky notes are skipped", () => {
  const flow = workflow([
    node("Note", [-500, -500], { type: "core.stickyNote" }),
    node("Start", [0, 0]), node("Up", [200, -100]), node("Down", [200, 100]),
  ], { Start: main("Up", "Down") });
  // Canvas order: top first, then left; the sticky note above all does not count.
  assert.equal(firstNode(flow)?.name, "Up");
  assert.equal(neighbourIn(flow, "Start", "right"), "Up");
  assert.equal(neighbourIn(flow, "Down", "left"), "Start");
  assert.equal(neighbourIn(flow, "Up", "down"), "Down");
  assert.equal(neighbourIn(flow, "Down", "down"), undefined);
  assert.equal(neighbourIn(flow, "Missing", "up"), undefined);
});

test("a webhook's addresses: its path or id, its methods; chat and form pages are hosted", () => {
  const hook = webhookAddress({ id: "n1", type: "core.webhook", parameters: { path: " /orders/new ", httpMethod: ["get", "post"] } }, "https://h");
  assert.deepEqual(hook, { path: "orders/new", methods: ["GET", "POST"], baseUrl: "https://h", testUrl: "https://h/webhook-test/orders/new", productionUrl: "https://h/webhook/orders/new" });
  assert.deepEqual(webhookAddress({ id: "n1", type: "core.webhook", webhookId: "wh", parameters: {} }, "b").methods, ["POST"]);
  const chat = webhookAddress({ id: "n2", type: "pi.chatTrigger", webhookId: "c1", parameters: { path: "ignored" } }, "b");
  assert.equal(chat.productionUrl, "b/chat/c1");
  assert.equal(chat.hosted, true);
  const form = webhookAddress({ id: "n3", type: "pi.formTrigger", parameters: { path: "signup" } }, "b");
  assert.deepEqual([form.testUrl, form.methods], ["b/form-test/signup", ["GET", "POST"]]);
});

test("a shown version is previewed as its differences to the base", () => {
  const base = workflow([node("A"), node("B")]);
  const version = { versionId: "v0", workflow: { ...workflow([node("A", [0, 0], { parameters: { x: 1 } }), node("C")]), versionId: "v0" } };
  const preview = versionPreview(version, base);
  assert.equal(preview.nodes.get("A"), "changed");
  assert.equal(preview.nodes.get("B"), "removed");
  assert.equal(preview.nodes.get("C"), "added");
  assert.deepEqual(preview.workflow.nodes.map((entry) => entry.name), ["A", "C", "B"]);
});

test("keys during a preview and past the editor's dialogs", () => {
  assert.equal(allowedWhilePreviewing("zoomIn"), true);
  assert.equal(allowedWhilePreviewing("delete"), false);
  assert.equal(reachesCanvas("delete", { dialog: true, creator: false }), false);
  assert.equal(reachesCanvas("save", { dialog: true, creator: false }), true);
  assert.equal(reachesCanvas("escape", { dialog: false, creator: true }), true);
  assert.equal(reachesCanvas("undo", { dialog: false, creator: true }), false);
  assert.equal(reachesCanvas("undo", { dialog: false, creator: false }), true);
});

test("the editor's paths, menu placement, export name, error banner and copied fragment", () => {
  assert.equal(editorPath("a b"), "/workflows/a%20b");
  assert.equal(editorPath("w", "evaluations"), "/workflows/w/evaluations");
  assert.equal(editorPath("w", "executions", "e/1"), "/workflows/w/executions/e%2F1");
  assert.deepEqual(contextMenuPosition({ x: 990, y: 790 }, 2, { width: 1000, height: 800 }), { left: 760, top: 712 });
  assert.equal(workflowFileName("My flow: v2"), "My_flow_v2.json");
  assert.equal(workflowFileName(""), "workflow.json");
  assert.deepEqual(errorBanner(new Error("boom")), { kind: "error", text: "boom" });
  rememberCopiedFragment("{\"nodes\":[]}");
  assert.equal(lastCopiedFragment(), "{\"nodes\":[]}");
});
