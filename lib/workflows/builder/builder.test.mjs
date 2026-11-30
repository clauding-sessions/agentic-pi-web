import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// 10-builder.md §2, §4: JSON Patch, normalising proposals, the diff by node id, partial acceptance,
// and the dry run of a builder test (agents and side effects only simulate).
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { applyJsonPatch, JsonPatchError } = await jiti.import("./json-patch.ts");
const { normalizeProposal, diffWorkflows, applySelectedChanges, diffIsEmpty } = await jiti.import("./proposal.ts");
const { buildWorkflowFile } = await jiti.import("../schema.ts");

test("JSON Patch: every operation, pointers with escapes, failures leave the input alone", () => {
  const doc = { a: { "b/c": 1, "d~e": [1, 2] }, list: [1, 2, 3] };
  const result = applyJsonPatch(doc, [
    { op: "add", path: "/list/-", value: 4 },
    { op: "add", path: "/list/0", value: 0 },
    { op: "remove", path: "/list/2" },
    { op: "replace", path: "/a/b~1c", value: 9 },
    { op: "copy", from: "/a/d~0e", path: "/copied" },
    { op: "move", from: "/copied", path: "/moved" },
    { op: "test", path: "/moved", value: [1, 2] },
  ]);
  assert.deepEqual(result, { a: { "b/c": 9, "d~e": [1, 2] }, list: [0, 1, 3, 4], moved: [1, 2] });
  assert.deepEqual(doc.list, [1, 2, 3]);
  assert.deepEqual(applyJsonPatch({ x: 1 }, [{ op: "replace", path: "", value: { y: 2 } }]), { y: 2 });
  assert.throws(() => applyJsonPatch(doc, [{ op: "test", path: "/list/0", value: 5 }]), JsonPatchError);
  assert.throws(() => applyJsonPatch(doc, [{ op: "remove", path: "/missing" }]), /does not exist/);
  assert.throws(() => applyJsonPatch(doc, [{ op: "add", path: "/list/9", value: 1 }]), /out of range/);
  assert.throws(() => applyJsonPatch(doc, [{ op: "add", path: "/__proto__", value: { polluted: true } }]), /may not be written/);
  assert.equal({}.polluted, undefined);
  assert.throws(() => applyJsonPatch(doc, [{ op: "move", from: "/a", path: "/a/inner" }]), /into itself/);
});

const base = buildWorkflowFile({
  name: "Base",
  nodes: [
    { id: "t", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
    { id: "a", name: "Agent", type: "pi.agent", typeVersion: 1, position: [300, 0], parameters: { prompt: "old" } },
    { id: "n", name: "Note", type: "core.noOp", typeVersion: 1, position: [600, 0], parameters: {} },
  ],
  connections: { Start: { main: [[{ node: "Agent", type: "main", index: 0 }]] }, Agent: { main: [[{ node: "Note", type: "main", index: 0 }]] } },
});

test("normalizeProposal keeps identity and ids, makes names unique and places new nodes", () => {
  const proposal = normalizeProposal(base, {
    name: "Renamed",
    nodes: [
      { name: "Start", type: "pi.manualTrigger" },
      { name: "Agent", type: "pi.agent", parameters: { prompt: "new" } },
      { name: "Notify", type: "pi.notify" },
      { name: "Notify", type: "pi.notify" },
    ],
    connections: {
      Start: { main: [[{ node: "Agent", type: "main", index: 0 }]] },
      Agent: { main: [[{ node: "Notify", type: "main", index: 0 }, { node: "Ghost", type: "main", index: 0 }]] },
    },
  }, { defaultVersion: (type) => (type === "pi.notify" ? 1 : undefined) });
  assert.equal(proposal.id, base.id);
  assert.equal(proposal.versionId, base.versionId);
  assert.equal(proposal.name, "Renamed");
  assert.deepEqual(proposal.nodes.map((node) => node.id).slice(0, 2), ["t", "a"]);
  assert.deepEqual(proposal.nodes.map((node) => node.name), ["Start", "Agent", "Notify", "Notify1"]);
  assert.equal(proposal.meta.builtWith, "pi");
  // Kept nodes keep their place; the new one sits right of its neighbour.
  assert.deepEqual(proposal.nodes[1].position, [300, 0]);
  assert.ok(proposal.nodes[2].position[0] > 300, JSON.stringify(proposal.nodes[2].position));
  // Edges to nodes that do not exist are dropped.
  assert.deepEqual(proposal.connections.Agent.main[0].map((target) => target.node), ["Notify"]);
  assert.throws(() => normalizeProposal(base, { nodes: Array.from({ length: 201 }, (_, index) => ({ name: `N${index}`, type: "core.noOp" })) }), /at most 200/);
  assert.throws(() => normalizeProposal(base, "nope"), /workflow object/);
});

test("diffWorkflows matches nodes by id: added, changed with fields and renames, removed, edges", () => {
  const after = normalizeProposal(base, {
    nodes: [
      { id: "t", name: "Start", type: "pi.manualTrigger", position: [0, 0] },
      { id: "a", name: "Lead agent", type: "pi.agent", position: [300, 0], parameters: { prompt: "new" } },
      { name: "Notify", type: "pi.notify", position: [600, 200] },
    ],
    connections: { Start: { main: [[{ node: "Lead agent", type: "main", index: 0 }]] }, "Lead agent": { main: [[{ node: "Notify", type: "main", index: 0 }]] } },
  });
  const diff = diffWorkflows(base, after);
  assert.deepEqual(diff.added, ["Notify"]);
  assert.deepEqual(diff.removed, ["Note"]);
  assert.deepEqual(diff.changed, [{ name: "Lead agent", previousName: "Agent", fields: ["name", "parameters", "connections"] }]);
  assert.deepEqual(diff.addedEdges.map((edge) => `${edge.source}>${edge.target}`), ["Lead agent>Notify"]);
  assert.deepEqual(diff.removedEdges.map((edge) => `${edge.source}>${edge.target}`), ["Agent>Note"]);
  assert.equal(diffIsEmpty(diffWorkflows(base, base)), true);
});

test("applySelectedChanges takes only the ticked nodes with their outgoing edges", () => {
  const after = normalizeProposal(base, {
    nodes: [
      { id: "t", name: "Start", type: "pi.manualTrigger", position: [0, 0] },
      { id: "a", name: "Agent", type: "pi.agent", position: [300, 0], parameters: { prompt: "new" } },
      { name: "Notify", type: "pi.notify", position: [600, 200] },
    ],
    connections: { Start: { main: [[{ node: "Agent", type: "main", index: 0 }]] }, Agent: { main: [[{ node: "Notify", type: "main", index: 0 }]] } },
  });
  const diff = diffWorkflows(base, after);
  // Only the new node: it is added, unconnected; the agent and Note stay as they were.
  const onlyNew = applySelectedChanges(base, after, diff, ["Notify"]);
  assert.deepEqual(onlyNew.nodes.map((node) => node.name), ["Start", "Agent", "Note", "Notify"]);
  assert.equal(onlyNew.nodes[1].parameters.prompt, "old");
  assert.deepEqual(onlyNew.connections.Agent.main[0].map((target) => target.node), ["Note"]);
  // The agent and the removal of Note: the agent's new edge to Notify needs Notify, which is not taken.
  const agentAndRemoval = applySelectedChanges(base, after, diff, ["Agent", "Note"]);
  assert.deepEqual(agentAndRemoval.nodes.map((node) => node.name), ["Start", "Agent"]);
  assert.equal(agentAndRemoval.nodes[1].parameters.prompt, "new");
  assert.equal(agentAndRemoval.connections.Agent, undefined);
  // Everything ticked equals the proposal's nodes and edges.
  const all = applySelectedChanges(base, after, diff, ["Agent", "Notify", "Note"]);
  assert.deepEqual(all.nodes.map((node) => node.name), ["Start", "Agent", "Notify"]);
  assert.deepEqual(all.connections, after.connections);
  assert.equal(all.name, base.name);
});

test("a builder test run simulates agents and side effects: no session, no push, no cost", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-builder-dry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  const { createWorkflowService } = await jiti.import("../service.ts");
  const { setAgentSessionDriver } = await jiti.import("../agent/session.ts");
  let sessions = 0;
  t.after(setAgentSessionDriver({ createSession: async () => { sessions += 1; throw new Error("no session in a dry run"); }, hasUnsettledSubagents: () => false }));
  const service = createWorkflowService({ agentDir: join(root, "agent"), assertCwdAllowed: async () => {}, startTriggers: false });
  t.after(() => service.close());
  const workflow = service.store.create({
    name: "Dry",
    nodes: [
      { id: "t", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "a", name: "Rate", type: "pi.agent", typeVersion: 1, position: [300, 0], parameters: { agentProfile: "reviewer", cwd: root, prompt: "=Rate {{ $json.title }}" } },
      { id: "p", name: "Parser", type: "pi.outputParser", typeVersion: 1, position: [300, 200], parameters: { schemaType: "fromExample", example: "{\"critical\": true}" } },
      { id: "i", name: "Critical?", type: "core.if", typeVersion: 1, position: [600, 0], parameters: { conditions: { combinator: "and", conditions: [{ leftValue: "={{ $json.structured.critical }}", operator: { type: "boolean", operation: "true" } }] } } },
      { id: "n", name: "Push", type: "pi.notify", typeVersion: 1, position: [900, 0], parameters: { title: "x" } },
    ],
    connections: {
      Start: { main: [[{ node: "Rate", type: "main", index: 0 }]] },
      Parser: { ai_outputParser: [[{ node: "Rate", type: "ai_outputParser", index: 0 }]] },
      Rate: { main: [[{ node: "Critical?", type: "main", index: 0 }]] },
      "Critical?": { main: [[{ node: "Push", type: "main", index: 0 }]] },
    },
  });
  const run = service.run({ workflow, mode: "builder_test", triggerNode: "Start", triggerItems: [{ json: { title: "Crash" } }], dryRun: true });
  const [summary, result] = await Promise.all([run.done, run.result]);
  assert.equal(summary.status, "success", summary.errorMessage);
  assert.equal(sessions, 0);
  const rate = result.runData.Rate[0].data.main[0][0].json;
  assert.equal(rate.dryRun, true);
  assert.match(rate.text, /dry run: Agent 'reviewer'.*Rate Crash/);
  assert.deepEqual(rate.structured, { critical: true });
  const push = result.runData.Push[0].data.main[0][0].json;
  assert.equal(push.dryRun, true);
  assert.equal(summary.costUsd ?? 0, 0);
});
