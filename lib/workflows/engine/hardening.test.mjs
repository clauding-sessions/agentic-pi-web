import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// P5 (02 §8, 01 §5, 06 §7): boot recovery (queued executions start again under their id, crashed
// ones resume where autoResumeCrashed allows), pruning of executions, their files, versions and
// audit entries, and the provider rate limit's window.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const root = mkdtempSync(join(tmpdir(), "pi-web-workflow-hardening-"));
const agentDir = join(root, "agent");
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(() => rmSync(root, { recursive: true, force: true }));
const { createWorkflowService } = await jiti.import("../service.ts");
const { takeProviderSlot, resetProviderWindowsForTests } = await jiti.import("../agent/rate-limit.ts");

const node = (name, type, parameters = {}, position = [0, 0]) => ({ id: name, name, type, typeVersion: 1, position, parameters });
const chain = (...names) => Object.fromEntries(names.slice(0, -1).map((name, index) => [name, { main: [[{ node: names[index + 1], type: "main", index: 0 }]] }]));
const settle = async (service, id, status = "success") => {
  for (let i = 0; i < 200 && service.executions.get(id)?.status !== status; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  return service.executions.get(id);
};

test("boot recovery: a queued execution runs under its id; a crashed one resumes only when allowed", async () => {
  let service = createWorkflowService({ agentDir, assertCwdAllowed: async () => {}, startTriggers: false });
  const make = (name, autoResumeCrashed) => service.store.create({
    name,
    settings: { autoResumeCrashed },
    nodes: [node("Start", "pi.manualTrigger"), node("Set", "core.set", { mode: "manual", includeOtherFields: true, assignments: { assignments: [{ id: "a", name: "seen", value: "yes", type: "string" }] } }, [200, 0]), node("End", "core.noOp", {}, [400, 0])],
    connections: chain("Start", "Set", "End"),
  });
  const resumable = make("resumable", true);
  const kept = make("kept", false);
  // Queued before the "restart": status new with its trigger payload.
  const queued = service.executions.create({ id: "queued1", workflow: resumable, mode: "trigger", triggerNode: "Start", triggerPayload: [{ json: { from: "queue" } }] });
  // Two runs cut off after Set: the stack points at End.
  const crashedRun = (id, workflow) => {
    service.executions.create({ id, workflow, mode: "trigger", triggerNode: "Start" });
    service.executions.markRunning(id, 999_999);
    const setItems = [{ json: { seen: "yes" }, pairedItem: { item: 0 } }];
    service.executions.saveProgress(id, {
      Start: [{ startTime: 1, executionTime: 1, executionStatus: "success", source: [null], data: { main: [[{ json: {} }]] } }],
      Set: [{ startTime: 2, executionTime: 1, executionStatus: "success", source: [{ previousNode: "Start", previousNodeOutput: 0, previousNodeRun: 0 }], data: { main: [setItems] } }],
    }, { stack: [{ node: "End", data: { main: [setItems] }, source: [{ previousNode: "Set", previousNodeOutput: 0, previousNodeRun: 0 }] }], waiting: [] });
    service.db.prepare("UPDATE executions SET heartbeat_at = ? WHERE id = ?").run(new Date(Date.now() - 120_000).toISOString(), id);
  };
  crashedRun("crashed1", resumable);
  crashedRun("crashed2", kept);
  await service.close();

  service = createWorkflowService({ agentDir, assertCwdAllowed: async () => {}, startTriggers: false });
  assert.equal(service.executions.get("crashed1").status, "crashed");
  assert.equal(service.executions.get("crashed2").status, "crashed");
  const result = service.recover(["crashed1", "crashed2"]);
  assert.deepEqual(result, { requeued: 1, resumed: 1 });
  const queuedDone = await settle(service, queued.id);
  assert.equal(queuedDone.status, "success");
  assert.equal(service.executions.getData(queued.id).runData.Start[0].data.main[0][0].json.from, "queue");
  const retry = service.executions.list({ mode: ["retry"] }).items.find((entry) => entry.retryOf === "crashed1");
  assert.ok(retry, "a retry of the resumable run");
  const done = await settle(service, retry.id);
  assert.equal(done.status, "success");
  const data = service.executions.getData(retry.id);
  // The run continued at End; Start and Set kept their earlier runs.
  assert.equal(data.runData.Set[0].startTime, 2);
  assert.equal(data.runData.End[0].data.main[0][0].json.seen, "yes");
  assert.equal(service.executions.list({ mode: ["retry"] }).items.filter((entry) => entry.retryOf === "crashed2").length, 0);
  await service.close();
});

test("pruning removes old and surplus executions with their files, old versions and audit entries", async () => {
  const service = createWorkflowService({ agentDir: join(root, "prune"), assertCwdAllowed: async () => {}, startTriggers: false });
  const workflow = service.store.create({ name: "prune", nodes: [node("Start", "pi.manualTrigger")] });
  for (let index = 0; index < 4; index += 1) service.store.save({ ...service.store.get(workflow.id), name: `prune ${index}` }, service.store.get(workflow.id).versionId);
  const day = 86_400_000;
  const finish = (id, ageDays) => {
    service.executions.create({ id, workflow, mode: "trigger", createdAt: new Date(Date.now() - ageDays * day).toISOString() });
    service.executions.finish(id, { status: "success", runData: {}, costUsd: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, keepData: true });
  };
  finish("old", 30);
  for (let index = 0; index < 12; index += 1) finish(`recent${String(index).padStart(2, "0")}`, 0.01 * (index + 1));
  service.executions.create({ id: "stillWaiting", workflow, mode: "trigger", createdAt: new Date(Date.now() - 40 * day).toISOString() });
  service.db.prepare("UPDATE executions SET status = 'waiting' WHERE id = 'stillWaiting'").run();
  const binaryDir = join(root, "prune", "workflow-data", "old");
  mkdirSync(binaryDir, { recursive: true });
  writeFileSync(join(binaryDir, "file"), "x");
  service.db.prepare("INSERT INTO audit_log (at, action) VALUES (?, 'ancient')").run(new Date(Date.now() - 100 * day).toISOString());
  service.settings.update({ pruneMaxAgeDays: 14, pruneMaxCount: 10, versionsMaxPerWorkflow: 2 });
  const result = await service.prune();
  assert.equal(result.executions, 3);
  assert.equal(service.executions.get("old"), undefined);
  assert.equal(service.executions.get("stillWaiting").status, "waiting");
  assert.deepEqual(service.executions.list({}).items.map((entry) => entry.id).filter((id) => id.startsWith("recent")).sort(), Array.from({ length: 10 }, (_, index) => `recent${String(index).padStart(2, "0")}`));
  assert.equal(existsSync(binaryDir), false);
  assert.equal(service.store.versions(workflow.id).length, 2);
  assert.equal(result.audit, 1);
  assert.equal(service.executions.auditEntries({ action: "pruned" }).length, 1);
  await service.close();
});

test("the provider window lets N prompts through per minute, then names the wait", () => {
  resetProviderWindowsForTests();
  const now = 1_000_000;
  assert.equal(takeProviderSlot("p", 2, now), 0);
  assert.equal(takeProviderSlot("p", 2, now + 10), 0);
  assert.equal(takeProviderSlot("p", 2, now + 20), 59_980);
  assert.equal(takeProviderSlot("other", 2, now + 20), 0);
  assert.equal(takeProviderSlot("p", 2, now + 60_001), 0);
});
