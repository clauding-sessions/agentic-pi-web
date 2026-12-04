// The workflow itself: list, create, read, save (version check), rename,
// delete, duplicate, activate, test webhook, manual run, versions, export,
// import and templates (Pi Web's app/api/workflows/route.ts and [id]/**).
import { readJson, readQuery, contentDisposition, type App } from "@pi2web/server";
import type { Item, WorkflowFile, WorkflowSettings } from "@pi2web/workflows";
import { partialRunState } from "@pi2web/workflows/engine/continue";
import { exportToN8n, importWorkflow, type ImportResult } from "@pi2web/workflows/import/n8n";
import { newId } from "@pi2web/workflows/ids";
import { checkWorkflowStructure } from "@pi2web/workflows/schema";
import { WORKFLOW_TEMPLATES, templateById } from "@pi2web/workflows/templates";
import { allowedProject } from "./host.ts";
import { ApiError, handled, idParam, listItems, webhookBase, workflowBody, type Ctx, type RouteDeps } from "./http.ts";
import {
  ActivateBody,
  CreateBody,
  DeleteQuery,
  DuplicateBody,
  ExportQuery,
  ImportBody,
  LimitQuery,
  ListQuery,
  PatchBody,
  RunBody,
  SaveBody,
  TemplateBody,
  TestWebhookBody,
} from "./schemas.ts";

/** The editor's unsaved state in place of the saved workflow; its structure is checked first. */
function editorState(saved: WorkflowFile, value: Record<string, unknown> | undefined): WorkflowFile {
  if (!value) return saved;
  const candidate = { ...(value as unknown as WorkflowFile), id: saved.id, schemaVersion: 1 as const, active: saved.active };
  const structural = checkWorkflowStructure(candidate);
  const first = structural[0];
  if (first) throw new ApiError("validation_failed", first.message, 422, { issues: structural });
  return candidate;
}

function items(value: unknown[] | undefined): Item[] | undefined {
  return value?.map((entry) => (entry && typeof entry === "object" && "json" in entry ? (entry as Item) : { json: (entry ?? {}) as Record<string, unknown> }));
}

/** Webhook ids must stay unique across workflows: a copy or an import gets fresh ones. */
function freshWebhookIds<T extends { webhookId?: unknown }>(nodes: T[]): T[] {
  return nodes.map((node) => (typeof node.webhookId === "string" ? { ...node, webhookId: newId() } : node));
}

function workflowAnswer(c: Ctx, deps: RouteDeps, workflow: WorkflowFile, status: 200 | 201 = 200, extra: Record<string, unknown> = {}): Response {
  return c.json({ ...workflowBody(deps.service(), workflow, deps.ctx, c.req.raw), ...extra }, status);
}

/**
 * Registered after every other route file: Hono runs handlers in the order
 * they were added, and `/api/workflows/:id` would also match
 * `/api/workflows/settings` and the other fixed paths.
 */
export function workflowRoutes(app: App, deps: RouteDeps): void {
  app.get(
    "/api/workflows",
    handled((c) => {
      const query = readQuery(c, ListQuery);
      const service = deps.service();
      service.store.syncIndex();
      const rows = service.store.list({
        ...(query.q ? { q: query.q } : {}),
        ...(query.tag ? { tag: query.tag } : {}),
        ...(query.active ? { active: query.active === "true" } : {}),
        ...(query.scope ? { scope: query.scope } : {}),
        ...(query.project ? { projectCwd: query.project } : {}),
      });
      if (query.sort === "name") rows.sort((left, right) => left.name.localeCompare(right.name));
      return c.json({ items: listItems(service, rows), nextCursor: null });
    }),
  );

  app.post(
    "/api/workflows",
    handled(async (c) => {
      const body = await readJson(c, CreateBody);
      const service = deps.service();
      const partial = (body.workflow ?? {}) as Partial<WorkflowFile> & Record<string, unknown>;
      let projectCwd: string | undefined;
      if (body.scope === "project") {
        if (!body.projectCwd?.trim()) throw new ApiError("invalid_request", "projectCwd is required for a project workflow");
        projectCwd = await allowedProject(service, body.projectCwd);
      }
      const workflow = service.store.create(
        {
          ...partial,
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(projectCwd ? { meta: { ...(partial.meta ?? {}), projectCwd } } : {}),
        },
        body.source === "import" ? "import" : "editor",
        projectCwd ? { projectCwd } : {},
      );
      if (projectCwd) service.triggers.watchFiles();
      return workflowAnswer(c, deps, workflow, 201);
    }),
  );

  app.post(
    "/api/workflows/import",
    handled(async (c) => {
      const body = await readJson(c, ImportBody);
      let result: ImportResult;
      try {
        result = importWorkflow(body.workflow);
      } catch (error) {
        // The importer's refusals are written for the user ("The file is not a workflow …").
        throw new ApiError("invalid_request", error instanceof Error ? error.message.slice(0, 500) : "The file is not a workflow");
      }
      const service = deps.service();
      const nodes = Array.isArray(result.workflow.nodes) ? (result.workflow.nodes as Record<string, unknown>[]) : [];
      const created = service.store.create({ ...result.workflow, nodes: freshWebhookIds(nodes) } as never, "import");
      service.executions.audit("workflow_imported", { workflowId: created.id, data: { native: result.native, warnings: result.warnings.length } });
      return workflowAnswer(c, deps, created, 201, { warnings: result.warnings });
    }),
  );

  app.get("/api/workflows/templates", (c) =>
    c.json({
      templates: WORKFLOW_TEMPLATES.map((template) => ({
        id: template.id,
        name: template.name,
        description: template.description,
        category: template.category,
        nodeTypes: [...new Set(template.nodes.map((node) => node.type))],
        nodeCount: template.nodes.length,
      })),
    }),
  );

  app.post(
    "/api/workflows/templates/:templateId",
    handled(async (c) => {
      const template = templateById(c.req.param("templateId") ?? "");
      if (!template) throw new ApiError("not_found", "No such template", 404);
      // The body is optional: the client sends the name in the user's language.
      const body = c.req.header("content-type") ? await readJson(c, TemplateBody) : {};
      const service = deps.service();
      const workflow = service.store.create(
        {
          name: body.name?.trim() ? body.name.trim().slice(0, 128) : template.name,
          nodes: structuredClone(template.nodes),
          connections: structuredClone(template.connections),
          meta: { templateId: template.id },
        } as never,
        "import",
      );
      if (template.dataset?.length) service.evaluations.saveDataset(workflow.id, template.dataset);
      service.executions.audit("template_used", { workflowId: workflow.id, data: { templateId: template.id } });
      return workflowAnswer(c, deps, workflow, 201);
    }),
  );

  app.get(
    "/api/workflows/:id",
    handled((c) => workflowAnswer(c, deps, deps.service().store.require(idParam(c, "id", "Workflow not found")))),
  );

  app.put(
    "/api/workflows/:id",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const body = await readJson(c, SaveBody);
      const source = body.source ?? "editor";
      const service = deps.service();
      const workflow = service.store.save({ ...(body.workflow as unknown as WorkflowFile), id }, body.versionId, source);
      // Saves are audited by version id only; autosaves would flood the log (12 §7).
      if (source !== "autosave") service.executions.audit("workflow_saved", { workflowId: id, data: { versionId: workflow.versionId, source } });
      // Saving an active workflow activates it again; on failure the old version keeps running (07 §1.2).
      await service.triggers.onSaved(workflow);
      return workflowAnswer(c, deps, workflow);
    }),
  );

  app.patch(
    "/api/workflows/:id",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const body = await readJson(c, PatchBody);
      const service = deps.service();
      const workflow = service.store.patch(
        id,
        {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.tags ? { tags: body.tags.filter((tag): tag is string => typeof tag === "string") } : {}),
          ...(body.settings ? { settings: body.settings as WorkflowSettings } : {}),
        },
        body.versionId,
      );
      service.executions.audit("workflow_saved", { workflowId: id, data: { versionId: workflow.versionId, source: "patch" } });
      await service.triggers.onSaved(workflow);
      return workflowAnswer(c, deps, workflow);
    }),
  );

  app.delete(
    "/api/workflows/:id",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const query = readQuery(c, DeleteQuery);
      const service = deps.service();
      service.store.require(id);
      await service.triggers.onDeleted(id);
      service.store.delete(id);
      if (query.keepExecutions !== "1") service.executions.deleteForWorkflow(id);
      service.executions.audit("workflow_deleted", { workflowId: id });
      return c.body(null, 204);
    }),
  );

  app.post(
    "/api/workflows/:id/duplicate",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const body = await readJson(c, DuplicateBody);
      const service = deps.service();
      const source = service.store.require(id);
      const copy = service.store.create({
        ...source,
        name: body.name?.trim() ? body.name : `${source.name} (copy)`,
        nodes: freshWebhookIds(source.nodes),
        staticData: {},
      });
      return workflowAnswer(c, deps, copy, 201);
    }),
  );

  app.post(
    "/api/workflows/:id/activate",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const body = await readJson(c, ActivateBody);
      const service = deps.service();
      await service.started;
      service.store.require(id);
      if (body.active) {
        await service.triggers.activate(id);
      } else {
        await service.triggers.deactivate(id);
        if (body.cancelRunning === true) {
          for (const executionId of service.manager.runningIds()) {
            if (service.executions.get(executionId)?.workflowId === id) service.manager.stop(executionId);
          }
        }
      }
      return c.json({ activation: service.triggers.activation(id, webhookBase(service, c.req.raw, deps.ctx)) });
    }),
  );

  app.post(
    "/api/workflows/:id/test-webhook",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const body = await readJson(c, TestWebhookBody);
      const service = deps.service();
      const saved = service.store.require(id);
      const workflow = editorState(saved, body.workflow);
      // The editor's nodes may lack a webhook id until saved: the saved one, or their own id.
      const savedIds = new Map(saved.nodes.map((node) => [node.id, node.webhookId]));
      const listening = { ...workflow, nodes: workflow.nodes.map((node) => (node.webhookId ? node : { ...node, webhookId: savedIds.get(node.id) ?? node.id })) };
      const { path, expiresAt } = service.triggers.registerTestWebhook(listening, body.nodeName);
      return c.json({ testUrl: `${webhookBase(service, c.req.raw, deps.ctx)}/webhook-test/${path}`, expiresAt });
    }),
  );

  app.get(
    "/api/workflows/:id/test-webhook",
    handled((c) => {
      const id = idParam(c, "id", "Workflow not found");
      const service = deps.service();
      const listener = service.triggers.testWebhookOf(id);
      return c.json(listener ? { testUrl: `${webhookBase(service, c.req.raw, deps.ctx)}/webhook-test/${listener.path}`, expiresAt: listener.expiresAt } : {});
    }),
  );

  app.delete(
    "/api/workflows/:id/test-webhook",
    handled((c) => {
      deps.service().triggers.unregisterTestWebhooks(idParam(c, "id", "Workflow not found"));
      return c.body(null, 204);
    }),
  );

  app.post(
    "/api/workflows/:id/run",
    handled(async (c) => {
      const id = idParam(c, "id", "Workflow not found");
      const body = await readJson(c, RunBody);
      const service = deps.service();
      const workflow = editorState(service.store.require(id), body.workflow);
      const pinData = (body.pinData as Record<string, Item[]> | undefined) ?? workflow.pinData;
      const startItems = items(body.startItems);
      const { destinationNode, triggerNode, previousExecutionId } = body;
      // With a destination and an earlier run of this workflow, clean ancestors keep that run's data (02 §12).
      const previous = destinationNode && previousExecutionId && service.executions.get(previousExecutionId)?.workflowId === id ? service.executions.getData(previousExecutionId) : undefined;
      const partial = destinationNode && previous ? partialRunState({ ...workflow, ...(pinData ? { pinData } : {}) }, destinationNode, previous) : null;
      const { executionId } = service.run({
        workflow: structuredClone(workflow),
        mode: "manual",
        ...(triggerNode ? { triggerNode } : {}),
        ...(destinationNode ? { destinationNode } : {}),
        ...(startItems ? { triggerItems: startItems } : {}),
        ...(partial ? { resume: partial } : {}),
        ...(pinData ? { pinData } : {}),
      });
      service.executions.audit("manual_run", { workflowId: id, executionId });
      return c.json({ executionId }, 202);
    }),
  );

  app.get(
    "/api/workflows/:id/versions",
    handled((c) => {
      const id = idParam(c, "id", "Workflow not found");
      const { limit } = readQuery(c, LimitQuery);
      const service = deps.service();
      service.store.require(id);
      return c.json({ items: service.store.versions(id, limit ?? 50) });
    }),
  );

  app.get(
    "/api/workflows/:id/versions/:versionId",
    handled((c) => {
      const id = idParam(c, "id", "Version not found");
      const versionId = c.req.param("versionId") ?? "";
      const workflow = versionId.length <= 128 ? deps.service().store.version(id, versionId) : undefined;
      if (!workflow) throw new ApiError("not_found", "Version not found", 404);
      return c.json({ workflow });
    }),
  );

  app.get(
    "/api/workflows/:id/export",
    handled((c) => {
      const id = idParam(c, "id", "Workflow not found");
      const { format } = readQuery(c, ExportQuery);
      const service = deps.service();
      const workflow = service.store.require(id);
      // Credentials only as { id, name }: never their data.
      const nodes = workflow.nodes.map((node) => ({
        ...node,
        ...(node.credentials ? { credentials: Object.fromEntries(Object.entries(node.credentials).map(([key, value]) => [key, { id: value.id, name: value.name }])) } : {}),
      }));
      let body: unknown;
      let unmapped: string[] = [];
      if (format === "n8n") {
        const exported = exportToN8n({ name: workflow.name, nodes: nodes as never, connections: workflow.connections as never, settings: workflow.settings as never, tags: workflow.tags });
        body = exported.workflow;
        unmapped = exported.unmapped;
      } else {
        const { staticData: _staticData, ...rest } = workflow;
        body = { ...rest, nodes, active: false };
      }
      const file = `${workflow.name.replace(/[^\w.-]+/g, "_") || "workflow"}${format === "n8n" ? ".n8n" : ""}.json`;
      service.executions.audit("workflow_exported", { workflowId: id, data: { format } });
      c.header("Content-Disposition", contentDisposition("attachment", file, "workflow.json"));
      if (unmapped.length) c.header("X-Pi-Unmapped-Types", unmapped.join(","));
      c.header("Content-Type", "application/json; charset=utf-8");
      return c.body(`${JSON.stringify(body, null, 2)}\n`);
    }),
  );

}
