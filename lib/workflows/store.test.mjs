import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { openWorkflowDb, migrate, MIGRATIONS } = await jiti.import("./db/index.ts");
const { WorkflowStore, WorkflowStoreError } = await jiti.import("./store.ts");
const { ExecutionRepository } = await jiti.import("./db/executions.ts");
const { createBuiltinRegistry } = await jiti.import("./nodes/index.ts");
const { validateWorkflow } = await jiti.import("./validate.ts");

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-workflow-store-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const db = openWorkflowDb(path.join(root, "workflows.db"));
  t.after(() => db.close());
  const registry = createBuiltinRegistry();
  const store = new WorkflowStore(db, {
    dir: path.join(root, "workflows"),
    trashDir: path.join(root, "workflows", ".trash"),
    registry: () => registry,
    validate: (workflow) => validateWorkflow(workflow, registry),
  });
  return { root, db, store, executions: new ExecutionRepository(db) };
}

const trigger = { id: "t", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} };

test("migrations run once and record their version", (t) => {
  const { db } = setup(t);
  assert.deepEqual(migrate(db, MIGRATIONS), []);
  assert.deepEqual(db.prepare("SELECT version FROM schema_migrations").all().map((row) => row.version), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
});

test("migration 5 rebuilds executions without losing rows or their cascades", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-migrate-"));
  try {
    const file = path.join(dir, "workflows.db");
    const old = openWorkflowDb(file, { migrations: MIGRATIONS.filter((migration) => migration.version < 5) });
    old.prepare(`INSERT INTO executions (id, workflow_id, workflow_version_id, workflow_name, mode, status, created_at) VALUES ('e1', 'w1', 'v1', 'W', 'manual', 'success', '2026-01-01T00:00:00Z')`).run();
    old.prepare(`INSERT INTO execution_data (execution_id, workflow_snapshot, run_data) VALUES ('e1', '{}', '{}')`).run();
    assert.throws(() => old.prepare(`INSERT INTO executions (id, workflow_id, workflow_version_id, workflow_name, mode, status, created_at) VALUES ('e2', 'w1', 'v1', 'W', 'evaluation', 'success', '2026-01-01T00:00:00Z')`).run());
    old.close();
    const db = openWorkflowDb(file);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM execution_data").get().n, 1, "child rows survive the rebuild");
    db.prepare(`INSERT INTO executions (id, workflow_id, workflow_version_id, workflow_name, mode, status, created_at) VALUES ('e2', 'w1', 'v1', 'W', 'evaluation', 'success', '2026-01-01T00:00:00Z')`).run();
    assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
    db.prepare("DELETE FROM executions WHERE id = 'e1'").run();
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM execution_data").get().n, 0, "the cascade still works");
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'executions_by_status'").get(), "indexes are back");
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("create, save with version check, list, versions, delete to trash", (t) => {
  const { store, root } = setup(t);
  const created = store.create({ name: "Daily report", nodes: [trigger], tags: ["Ops", "ops", "ai"] });
  assert.deepEqual(created.tags, ["Ops", "ai"]);
  assert.ok(fs.existsSync(path.join(root, "workflows", `${created.id}.json`)));

  const saved = store.save({ ...created, name: "Daily summary" }, created.versionId);
  assert.notEqual(saved.versionId, created.versionId);
  assert.throws(() => store.save({ ...created, name: "stale" }, created.versionId), (error) => error instanceof WorkflowStoreError && error.code === "version_conflict" && error.status === 409);

  const listed = store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, "Daily summary");
  assert.deepEqual(listed[0].triggerTypes, ["pi.manualTrigger"]);
  assert.equal(store.list({ q: "summary" }).length, 1);
  assert.equal(store.list({ tag: "AI" }).length, 1);
  assert.equal(store.list({ q: "nothing" }).length, 0);
  assert.equal(store.versions(created.id).length, 2);
  assert.equal(store.version(created.id, created.versionId).name, "Daily report");

  const active = store.setActive(created.id, true);
  assert.equal(active.versionId, saved.versionId);
  assert.equal(store.list({ active: true }).length, 1);

  store.delete(created.id);
  assert.equal(store.get(created.id), undefined);
  assert.ok(fs.existsSync(path.join(root, "workflows", ".trash", `${created.id}.json`)));
  assert.equal(store.list().length, 0);
});

test("structural errors refuse saving; semantic issues are indexed", (t) => {
  const { store } = setup(t);
  const created = store.create({ name: "Broken", nodes: [{ ...trigger, type: "pi.nope" }] });
  assert.equal(store.list()[0].issues[0].code, "unknown_node_type");
  assert.throws(() => store.save({ ...created, nodes: [{ name: "x" }] }, created.versionId), (error) => error.code === "validation_failed");
});

test("external file changes are picked up by syncIndex", (t) => {
  const { store, root } = setup(t);
  const created = store.create({ name: "Original", nodes: [trigger] });
  const file = path.join(root, "workflows", `${created.id}.json`);
  const edited = { ...JSON.parse(fs.readFileSync(file, "utf8")), name: "Edited by hand", versionId: "manual1" };
  fs.writeFileSync(file, JSON.stringify(edited));
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(file, future, future);
  fs.writeFileSync(path.join(root, "workflows", "broken.json"), "{ nope");
  const { changed } = store.syncIndex();
  assert.deepEqual(changed, [created.id]);
  const names = store.list().map((item) => item.name).sort();
  assert.deepEqual(names, ["Edited by hand", "broken.json"]);
  assert.equal(store.versions(created.id)[0].source, "external");
  assert.equal(store.list().find((item) => item.id === "broken").issues[0].code, "schema");
});

test("executions: create, progress, finish, list with cursor, crash recovery, agent runs", (t) => {
  const { store, executions } = setup(t);
  const workflow = store.create({ name: "Exec", nodes: [trigger] });
  for (let index = 0; index < 3; index += 1) {
    executions.create({ id: `e${index}`, workflow, mode: "manual", createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString() });
  }
  executions.markRunning("e0");
  executions.saveProgress("e0", { Start: [] }, []);
  executions.finish("e0", { status: "success", runData: { Start: [{ startTime: 1, executionTime: 1, executionStatus: "success", source: [null] }] }, costUsd: 0.5, tokens: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, keepData: true });
  assert.equal(executions.get("e0").status, "success");
  assert.equal(executions.get("e0").costUsd, 0.5);
  assert.equal(executions.getData("e0").runData.Start.length, 1);

  executions.finish("e1", { status: "success", runData: {}, costUsd: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, keepData: false });
  assert.equal(executions.getData("e1"), undefined);

  const page1 = executions.list({ limit: 2 });
  assert.deepEqual(page1.items.map((item) => item.id), ["e2", "e1"]);
  const page2 = executions.list({ limit: 2, cursor: page1.nextCursor });
  assert.deepEqual(page2.items.map((item) => item.id), ["e0"]);
  assert.equal(page2.nextCursor, null);
  assert.deepEqual(executions.list({ status: ["new"] }).items.map((item) => item.id), ["e2"]);

  executions.markRunning("e2", 999_999);
  assert.deepEqual(executions.markCrashed({ now: Date.now() + 120_000 }).map((item) => item.id), ["e2"]);
  assert.equal(executions.get("e2").status, "crashed");

  executions.upsertAgentRun({ executionId: "e0", nodeName: "Agent", runIndex: 0, itemIndex: 0, sessionId: "s1", status: "running", costUsd: 0, tokensInput: 0, tokensOutput: 0, startedAt: new Date().toISOString() });
  executions.upsertAgentRun({ executionId: "e0", nodeName: "Agent", runIndex: 0, itemIndex: 0, sessionId: "s1", status: "success", costUsd: 0.1, tokensInput: 5, tokensOutput: 6, startedAt: new Date().toISOString() });
  assert.equal(executions.agentRuns("e0").length, 1);
  assert.equal(executions.agentRunBySession("s1").status, "success");

  assert.deepEqual(executions.delete(["e0", "e2"]).sort(), ["e0", "e2"]);
  assert.equal(executions.agentRuns("e0").length, 0);
});

test("project workflows live in <project>/.pi/workflows, need trust, and the global file wins an id clash", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-workflow-projects-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const db = openWorkflowDb(path.join(root, "workflows.db"));
  t.after(() => db.close());
  const registry = createBuiltinRegistry();
  const trusted = new Set();
  const store = new WorkflowStore(db, {
    dir: path.join(root, "workflows"),
    trashDir: path.join(root, "workflows", ".trash"),
    registry: () => registry,
    validate: (workflow) => validateWorkflow(workflow, registry),
    isProjectTrusted: (cwd) => trusted.has(cwd),
  });
  const project = path.join(root, "repo");
  fs.mkdirSync(project);
  trusted.add(project);

  const created = store.create({ name: "Repo checks", nodes: [trigger] }, "editor", { projectCwd: project });
  const file = path.join(project, ".pi", "workflows", `${created.id}.json`);
  assert.ok(fs.existsSync(file));
  assert.deepEqual(store.projects().map((entry) => [entry.cwd, entry.trusted]), [[project, true]]);
  assert.deepEqual(store.scopeOf(created.id), { scope: "project", projectCwd: project });
  assert.equal(store.list({ scope: "project" }).length, 1);
  assert.equal(store.list({ scope: "global" }).length, 0);
  assert.equal(store.list({ projectCwd: project })[0].name, "Repo checks");

  // Saving keeps the file where it is.
  const saved = store.save({ ...created, name: "Repo checks 2" }, created.versionId);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).name, "Repo checks 2");
  assert.equal(store.get(created.id).versionId, saved.versionId);

  // A file that arrives with the repository (git pull) is indexed; external edits too.
  const pulled = { ...saved, id: "pulledWorkflow01", name: "From git", versionId: "v-pulled" };
  fs.writeFileSync(path.join(project, ".pi", "workflows", "pulledWorkflow01.json"), JSON.stringify(pulled));
  store.syncIndex();
  assert.equal(store.list({ projectCwd: project }).length, 2);

  // An untrusted project: listed with an error, never runs.
  trusted.delete(project);
  assert.equal(store.trustIssue(created.id).code, "project_not_trusted");
  assert.ok(store.list({ projectCwd: project }).every((row) => row.issues.some((issue) => issue.code === "project_not_trusted")));
  trusted.add(project);
  assert.equal(store.trustIssue(created.id), undefined);

  // The same id in the global folder wins; the project copy is skipped.
  fs.mkdirSync(path.join(root, "workflows"), { recursive: true });
  fs.writeFileSync(path.join(root, "workflows", "pulledWorkflow01.json"), JSON.stringify({ ...pulled, name: "Global twin" }));
  store.syncIndex();
  assert.equal(store.get("pulledWorkflow01").name, "Global twin");
  assert.equal(store.scopeOf("pulledWorkflow01").scope, "global");
  assert.ok(store.watchedDirs().includes(path.join(project, ".pi", "workflows")));

  // Forgetting the folder drops its rows; the files stay.
  store.removeProject(project);
  assert.equal(store.list({ scope: "project" }).length, 0);
  assert.ok(fs.existsSync(file));
  store.syncIndex();
  assert.equal(store.get(created.id), undefined);
});
