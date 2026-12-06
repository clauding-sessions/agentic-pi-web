/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { manualWorkflow, workflowsApp } from "./test-support.ts";

const json = async (res: Response | Promise<Response>) => {
  const r = await res;
  return { status: r.status, body: (await r.json()) as any, headers: r.headers };
};

async function waitFor<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

test("create, read, save with the version check, rename, list, versions, export, delete", async (t) => {
  const { call } = await workflowsApp(t);
  const created = await json(call("/api/workflows", { workflow: manualWorkflow(), name: "First" }));
  assert.equal(created.status, 201);
  const { id, versionId } = created.body.workflow;
  assert.equal(created.body.workflow.name, "First");
  assert.equal(created.body.scope, "global");
  assert.equal(created.body.activation.active, false);

  const read = await json(call(`/api/workflows/${id}`));
  assert.equal(read.body.workflow.id, id);
  assert.equal(read.body.webhookBaseUrl, "", "the test app has no public listener");
  assert.equal(read.body.unreachableNodes, undefined, "a manual trigger needs no public link");
  assert.equal(read.headers.get("cache-control"), "no-store");

  const stale = await json(call(`/api/workflows/${id}`, { workflow: read.body.workflow, versionId: "old" }, "PUT"));
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "version_conflict");
  const saved = await json(call(`/api/workflows/${id}`, { workflow: { ...read.body.workflow, name: "Saved" }, versionId }, "PUT"));
  assert.equal(saved.status, 200);
  assert.notEqual(saved.body.workflow.versionId, versionId);

  const renamed = await json(call(`/api/workflows/${id}`, { name: "Renamed", tags: ["a", 3], versionId: saved.body.workflow.versionId }, "PATCH"));
  assert.equal(renamed.body.workflow.name, "Renamed");
  assert.deepEqual(renamed.body.workflow.tags, ["a"]);

  const list = await json(call("/api/workflows?sort=name"));
  assert.deepEqual(list.body.items.map((item: any) => item.name), ["Renamed"]);
  assert.equal((await json(call("/api/workflows?q=nothing"))).body.items.length, 0);

  const versions = await json(call(`/api/workflows/${id}/versions`));
  assert.ok(versions.body.items.length >= 2);
  const first = await json(call(`/api/workflows/${id}/versions/${versionId}`));
  assert.equal(first.body.workflow.name, "First");
  assert.equal((await call(`/api/workflows/${id}/versions/none`)).status, 404);
  // Restore (T9.2/2): the earlier version becomes the newest; the body names the current one.
  const current = renamed.body.workflow.versionId;
  const restoreFirst = (body: unknown) => json(call(`/api/workflows/${id}/versions/${versionId}/restore`, body));
  assert.deepEqual([(await restoreFirst({ versionId: "old" })).body.code], ["version_conflict"]);
  const restored = await restoreFirst({ versionId: current });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.workflow.name, "First");
  assert.notEqual(restored.body.workflow.versionId, current);
  assert.equal((await json(call(`/api/workflows/${id}/versions`))).body.items[0].source, "restore");
  assert.equal((await call(`/api/workflows/${id}/versions/none/restore`, { versionId: restored.body.workflow.versionId })).status, 404);
  assert.equal((await call(`/api/workflows/${id}`, { name: "Renamed", versionId: restored.body.workflow.versionId }, "PATCH")).status, 200);

  const exported = await call(`/api/workflows/${id}/export?format=pi`);
  assert.match(exported.headers.get("content-disposition") ?? "", /^attachment; filename="Renamed\.json"/);
  const file = (await exported.json()) as any;
  assert.equal(file.active, false);
  assert.equal(file.staticData, undefined);
  assert.equal((await call(`/api/workflows/${id}/export?format=xml`)).status, 400);

  const copy = await json(call(`/api/workflows/${id}/duplicate`, {}));
  assert.equal(copy.status, 201);
  assert.equal(copy.body.workflow.name, "Renamed (copy)");

  assert.equal((await call(`/api/workflows/${id}`, undefined, "DELETE")).status, 204);
  const gone = await json(call(`/api/workflows/${id}`));
  assert.deepEqual([gone.status, gone.body.code], [404, "not_found"]);
  assert.equal((await json(call("/api/workflows/not.an.id"))).status, 404);
});

test("without a public address the editor names the nodes whose public link stays empty (T9.4/7)", async (t) => {
  const { call } = await workflowsApp(t);
  const hook = { id: "h", name: "Hook", type: "pi.webhook", typeVersion: 1, position: [0, 0], parameters: { path: "in" } };
  const created = await json(call("/api/workflows", { workflow: { ...manualWorkflow(), nodes: [...manualWorkflow().nodes, hook] }, name: "Hooked" }));
  assert.deepEqual(created.body.unreachableNodes, ["Hook"]);
  const settings = (await json(call("/api/workflows/settings"))).body;
  assert.equal((await call("/api/workflows/settings", { ...settings, publicUrl: "https://hooks.example.com" }, "PUT")).status, 200);
  const read = await json(call(`/api/workflows/${created.body.workflow.id}`));
  assert.equal(read.body.webhookBaseUrl, "https://hooks.example.com");
  assert.equal(read.body.unreachableNodes, undefined);
});

test("fixed paths are not taken for a workflow id; bodies need JSON and valid fields", async (t) => {
  const { call } = await workflowsApp(t);
  assert.equal(typeof (await json(call("/api/workflows/settings"))).body.timezone, "string");
  assert.ok((await json(call("/api/workflows/templates"))).body.templates.length > 0);
  assert.deepEqual((await json(call("/api/workflows/credentials"))).body.items, []);
  assert.deepEqual((await json(call("/api/workflows/variables"))).body.items, []);
  assert.ok(Array.isArray((await json(call("/api/workflows/node-types"))).body.nodeTypes));
  assert.ok(Array.isArray((await json(call("/api/workflows/executions"))).body.items));
  assert.ok(Array.isArray((await json(call("/api/workflows/projects"))).body.projects));

  const form = await call("/api/workflows", undefined, "POST", { "content-type": "application/x-www-form-urlencoded" });
  assert.equal(form.status, 415);
  const bad = await json(call("/api/workflows/x1/activate", { active: "yes" }));
  assert.deepEqual([bad.status, bad.body.error], [400, "Invalid field: active"]);
  const vars = await json(call("/api/workflows/variables", { items: [{ key: "bad key", value: "1" }] }, "PUT"));
  assert.deepEqual([vars.status, vars.body.code], [400, "invalid_request"]);
  const ok = await json(call("/api/workflows/variables", { items: [{ key: "A", value: 1 }] }, "PUT"));
  assert.deepEqual(ok.body.items.map((item: any) => [item.key, item.value]), [["A", "1"]]);
});

test("a manual run is an execution; its data, stop, retry refusal and binary ids stay its own", async (t) => {
  const { call } = await workflowsApp(t);
  const { id } = (await json(call("/api/workflows", { workflow: manualWorkflow() }))).body.workflow;
  const run = await json(call(`/api/workflows/${id}/run`, {}));
  assert.equal(run.status, 202);
  const { executionId } = run.body;
  const done = await waitFor(async () => {
    const one = await json(call(`/api/workflows/executions/${executionId}?includeData=1`));
    return one.body.execution?.status === "success" ? one.body : undefined;
  }, "the run");
  assert.equal(done.workflow.id, id);
  assert.ok(done.runData.Start);
  const listed = await json(call(`/api/workflows/executions?workflowId=${id}&status=success,bogus`));
  assert.deepEqual(listed.body.items.map((item: any) => item.id), [executionId]);

  assert.equal((await json(call(`/api/workflows/executions/${executionId}/stop`, {}))).body.code, "execution_not_running");
  assert.equal((await json(call(`/api/workflows/executions/${executionId}/retry`, {}))).body.code, "not_retryable");
  assert.equal((await call(`/api/workflows/executions/other.abcdefgh12/binary/${executionId}.abcdefgh12`)).status, 404);
  assert.equal((await call(`/api/workflows/executions/${executionId}/binary/other.abcdefgh12`)).status, 404);

  const invalid = await json(call(`/api/workflows/${id}/run`, { workflow: { nodes: "no" } }));
  assert.deepEqual([invalid.status, invalid.body.code], [422, "validation_failed"]);
  assert.equal((await call(`/api/workflows/executions/${executionId}`, undefined, "DELETE")).status, 204);
  assert.equal((await call(`/api/workflows/executions/${executionId}`)).status, 404);
});

test("credentials are listed without values and read masked; one in use is not deleted without force", async (t) => {
  const { call } = await workflowsApp(t);
  const created = await json(call("/api/workflows/credentials", { name: "Key", type: "httpHeaderAuth", data: { name: "X-Key", value: "s3cret" } }));
  assert.equal(created.status, 201);
  const { id } = created.body;
  const list = await json(call("/api/workflows/credentials"));
  assert.equal(JSON.stringify(list.body).includes("s3cret"), false);
  const masked = await json(call(`/api/workflows/credentials/${id}`));
  assert.equal(masked.body.data.value, "__secret__");
  assert.equal((await json(call(`/api/workflows/credentials/${id}/test`, {}))).body.ok, true);
  const taken = await json(call("/api/workflows/credentials", { name: "Key", type: "httpHeaderAuth", data: {} }));
  assert.deepEqual([taken.status, taken.body.code], [409, "credential_name_taken"]);
  const unknown = await json(call("/api/workflows/credentials", { name: "Other", type: "nope", data: {} }));
  assert.equal(unknown.status, 400);
  assert.equal((await call(`/api/workflows/credentials/${id}`, undefined, "DELETE")).status, 204);
  assert.equal((await call(`/api/workflows/credentials/${id}`)).status, 404);
});

test("a project workflow needs an allowed, trusted folder; trusting it from the Workflows page records the decision", async (t) => {
  const { call, base, project } = await workflowsApp(t);
  const outside = join(base, "outside");
  mkdirSync(outside);
  const denied = await json(call("/api/workflows", { workflow: manualWorkflow(), scope: "project", projectCwd: outside }));
  assert.deepEqual([denied.status, denied.body.code], [403, "cwd_not_allowed"]);
  const untrusted = await json(call("/api/workflows", { workflow: manualWorkflow(), scope: "project", projectCwd: project }));
  assert.deepEqual([untrusted.status, untrusted.body.code], [403, "project_not_trusted"]);
  assert.equal((await json(call("/api/workflows/projects", { cwd: outside, trust: true }))).status, 403);

  const added = await json(call("/api/workflows/projects", { cwd: project, trust: true }));
  assert.equal(added.status, 200);
  assert.deepEqual(added.body.projects.map((p: any) => [p.cwd, p.trusted]), [[project, true]]);
  const created = await json(call("/api/workflows", { workflow: manualWorkflow("In project"), scope: "project", projectCwd: project }));
  assert.equal(created.status, 201);
  assert.deepEqual([created.body.scope, created.body.projectCwd], ["project", project]);
  assert.equal((await json(call("/api/workflows/projects"))).body.projects[0].workflows, 1);
  const backup = await json(call("/api/workflows/backup", { target: join(outside, "backup") }));
  assert.deepEqual([backup.status, backup.body.code], [403, "cwd_not_allowed"]);
  const inside = await json(call("/api/workflows/backup", { target: join(project, "backup") }));
  assert.equal(inside.status, 200);
  assert.equal((await json(call("/api/workflows/backup", { target: join(project, "backup") }))).status, 409);
});
