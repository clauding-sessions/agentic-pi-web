import "../../test-support/hermetic-env.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyJsonPatch, JsonPatchError } from "./json-patch.ts";
import { normalizeProposal, diffWorkflows, applySelectedChanges, diffIsEmpty } from "./proposal.ts";
import { WorkflowBuilder, proposalReply } from "./host.ts";
import { buildWorkflowFile } from "../schema.ts";
import { createWorkflowService } from "../service.ts";
import { setAgentSessionDriver } from "../agent/session.ts";
import { subscribeExecutionEvents } from "../engine/events.ts";

// 10-builder.md §2, §4 (Pi Web's builder.test.mjs): JSON Patch, normalising proposals, the diff by
// node id, partial acceptance, the dry run of a builder test, and the builder's state per workflow.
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
  const root = mkdtempSync(join(tmpdir(), "pi2web-builder-dry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let sessions = 0;
  t.after(setAgentSessionDriver({ createSession: async () => { sessions += 1; throw new Error("no session in a dry run"); }, hasUnsettledSubagents: () => false }));
  const service = createWorkflowService({ agentDir: join(root, "agent"), host: { assertCwdAllowed: async () => {} } });
  await service.started;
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

test("WorkflowBuilder: draft, one proposal per workflow, accept saves as builder, reject, conflicts, test run", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi2web-builder-state-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const service = createWorkflowService({ agentDir: join(root, "agent"), host: { assertCwdAllowed: async () => {} } });
  await service.started;
  t.after(() => service.close());
  const events = [];
  t.after(subscribeExecutionEvents((event) => events.push(event)));
  const builder = new WorkflowBuilder(service);
  const saved = service.store.create({
    name: "Flow",
    nodes: [
      { id: "t", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "s", name: "Set", type: "core.set", typeVersion: 1, position: [300, 0], parameters: {} },
    ],
    connections: { Start: { main: [[{ node: "Set", type: "main", index: 0 }]] } },
  });

  // The editor's unsaved draft is what the builder reads; credentials only by id, name and type.
  builder.setDraft(saved.id, { ...saved, name: "Draft name" });
  const view = builder.workflowForBuilder(saved.id);
  assert.equal(view.workflow.name, "Draft name");
  assert.equal(view.workflow.staticData, undefined);
  assert.throws(() => builder.current("missing"), /does not exist/);

  const proposal = builder.propose(saved.id, { summary: "  Add a note  ", patch: [{ op: "add", path: "/nodes/-", value: { name: "Done", type: "core.noOp" } }] });
  assert.equal(proposal.summary, "Add a note");
  assert.deepEqual(proposal.diff.added, ["Done"]);
  assert.equal(builder.getProposal(saved.id)?.id, proposal.id);
  assert.ok(events.some((event) => event.type === "builder_proposal" && event.proposalId === proposal.id));
  assert.deepEqual(proposalReply(proposal).changes.added, ["Done"]);
  assert.throws(() => builder.propose(saved.id, {}), /workflow or a patch/);

  // A dry test run of the proposal: per node status and items.
  const run = await builder.testRun(saved.id, { proposalId: proposal.id, realRun: false });
  assert.equal(run.status, "success");
  assert.equal(run.dryRun, true);
  assert.equal(run.nodes.Set.status, "success");
  await assert.rejects(builder.testRun(saved.id, { proposalId: "other", realRun: false }), /no longer open/);

  // A stale version is a conflict; the proposal stays open.
  assert.throws(() => builder.acceptProposal(saved.id, proposal.id, "stale"), (error) => error.code === "version_conflict");
  const accepted = builder.acceptProposal(saved.id, proposal.id, saved.versionId);
  assert.deepEqual(accepted.nodes.map((node) => node.name), ["Start", "Set", "Done"]);
  assert.equal(accepted.name, "Draft name");
  assert.equal(accepted.meta.builtWith, "pi");
  assert.equal(builder.getProposal(saved.id), undefined);
  assert.equal(builder.workflowForBuilder(saved.id).lastProposal, "accepted");
  assert.ok(events.some((event) => event.type === "builder_proposal" && event.proposalId === null));

  // Rejecting forgets the proposal and says so to the next workflow_get.
  const second = builder.propose(saved.id, { workflow: { ...accepted, name: "Other" } });
  assert.throws(() => builder.rejectProposal(saved.id, "nope"), /no longer open/);
  builder.rejectProposal(saved.id, second.id);
  assert.equal(builder.workflowForBuilder(saved.id).lastProposal, "rejected");

  // The builder session's record.
  assert.equal(builder.sessionRecord(saved.id), undefined);
  builder.setSessionRecord(saved.id, { sessionId: "s1", sessionPath: "/x/s1.jsonl" });
  builder.setSessionRecord(saved.id, { sessionId: "s2", sessionPath: "/x/s2.jsonl" });
  assert.deepEqual(builder.sessionRecord(saved.id), { sessionId: "s2", sessionPath: "/x/s2.jsonl" });
  assert.deepEqual(builder.credentialsList(), []);
  assert.ok(builder.workflowsList().some((row) => row.id === saved.id));
});
