// What the editor does to a workflow: list, create (empty, imported, from a
// template, as a copy), save, rename, delete, activate, listen for a test
// webhook, run by hand, read its versions and export it. Every change that
// matters later is written to the audit log here.
import type { ServerContext } from "@pi2web/server";
import type { Item, WorkflowFile, WorkflowService, WorkflowSettings } from "@pi2web/workflows";
import { partialRunState } from "@pi2web/workflows/engine/continue";
import { newId } from "@pi2web/workflows/ids";
import { exportToN8n, importWorkflow, type ImportResult } from "@pi2web/workflows/import/n8n";
import { checkWorkflowStructure } from "@pi2web/workflows/schema";
import { WORKFLOW_TEMPLATES, templateById } from "@pi2web/workflows/templates";
import type { z } from "zod";
import type { CreateBody, ListQuery, PatchBody, RunBody } from "../models/schemas.ts";
import { ApiError } from "./api-error.ts";
import { allowedProject } from "./host.ts";
import { listItems, webhookBase, workflowBody, type WorkflowListItem } from "./workflow-views.ts";

type SaveSource = "editor" | "autosave" | "builder" | "restore";

export class WorkflowActions {
  readonly #service: () => WorkflowService;
  readonly #ctx: ServerContext;

  /** `service` throws while the workflow service is unavailable. */
  constructor(service: () => WorkflowService, ctx: ServerContext) {
    this.#service = service;
    this.#ctx = ctx;
  }

  /** `{ workflow, issues, scope, activation, … }`: what the editor reads after every change. */
  answer(workflow: WorkflowFile, host: string | undefined): Record<string, unknown> {
    return workflowBody(this.#service(), workflow, this.#ctx, host);
  }

  list(query: z.infer<typeof ListQuery>): WorkflowListItem[] {
    const service = this.#service();
    service.store.syncIndex();
    const rows = service.store.list({
      ...(query.q ? { q: query.q } : {}),
      ...(query.tag ? { tag: query.tag } : {}),
      ...(query.active ? { active: query.active === "true" } : {}),
      ...(query.scope ? { scope: query.scope } : {}),
      ...(query.project ? { projectCwd: query.project } : {}),
    });
    if (query.sort === "name") rows.sort((left, right) => left.name.localeCompare(right.name));
    return listItems(service, rows);
  }

  get(id: string): WorkflowFile {
    return this.#service().store.require(id);
  }

  /** A new workflow, global or in a trusted project folder (`<cwd>/.pi/workflows`). */
  async create(body: z.infer<typeof CreateBody>): Promise<WorkflowFile> {
    const service = this.#service();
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
    return workflow;
  }

  /** A Pi Web or n8n workflow file, inactive, with fresh webhook ids. */
  importFile(file: unknown): { workflow: WorkflowFile; warnings: ImportResult["warnings"] } {
    let result: ImportResult;
    try {
      result = importWorkflow(file);
    } catch (error) {
      // The importer's refusals are written for the user ("The file is not a workflow …").
      throw new ApiError("invalid_request", error instanceof Error ? error.message.slice(0, 500) : "The file is not a workflow");
    }
    const service = this.#service();
    const nodes = Array.isArray(result.workflow.nodes) ? (result.workflow.nodes as Record<string, unknown>[]) : [];
    const workflow = service.store.create({ ...result.workflow, nodes: freshWebhookIds(nodes) } as never, "import");
    service.auditLog.record("workflow_imported", { workflowId: workflow.id, data: { native: result.native, warnings: result.warnings.length } });
    return { workflow, warnings: result.warnings };
  }

  templates() {
    return WORKFLOW_TEMPLATES.map((template) => ({
      id: template.id,
      name: template.name,
      description: template.description,
      category: template.category,
      nodeTypes: [...new Set(template.nodes.map((node) => node.type))],
      nodeCount: template.nodes.length,
    }));
  }

  /** A workflow from a bundled template, named in the user's language when the editor sends a name. */
  fromTemplate(templateId: string, name: string | undefined): WorkflowFile {
    const template = templateById(templateId);
    if (!template) throw new ApiError("not_found", "No such template");
    const service = this.#service();
    const workflow = service.store.create(
      {
        name: name?.trim() ? name.trim().slice(0, 128) : template.name,
        nodes: structuredClone(template.nodes),
        connections: structuredClone(template.connections),
        meta: { templateId: template.id },
      } as never,
      "import",
    );
    if (template.dataset?.length) service.evaluations.saveDataset(workflow.id, template.dataset);
    service.auditLog.record("template_used", { workflowId: workflow.id, data: { templateId: template.id } });
    return workflow;
  }

  /** Saves the editor's workflow if `versionId` is still the saved one; an active workflow is activated again. */
  async save(id: string, workflow: Record<string, unknown>, versionId: string, source: SaveSource): Promise<WorkflowFile> {
    const service = this.#service();
    const saved = service.store.save({ ...(workflow as unknown as WorkflowFile), id }, versionId, source);
    // Saves are audited by version id only; autosaves would flood the log (12 §7).
    if (source !== "autosave") service.auditLog.record("workflow_saved", { workflowId: id, data: { versionId: saved.versionId, source } });
    // On a failed activation the old version keeps running (07 §1.2).
    await service.triggers.onSaved(saved);
    return saved;
  }

  /** Name, tags or settings only. */
  async patch(id: string, body: z.infer<typeof PatchBody>): Promise<WorkflowFile> {
    const service = this.#service();
    const workflow = service.store.patch(
      id,
      {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.tags ? { tags: body.tags.filter((tag): tag is string => typeof tag === "string") } : {}),
        ...(body.settings ? { settings: body.settings as WorkflowSettings } : {}),
      },
      body.versionId,
    );
    service.auditLog.record("workflow_saved", { workflowId: id, data: { versionId: workflow.versionId, source: "patch" } });
    await service.triggers.onSaved(workflow);
    return workflow;
  }

  async delete(id: string, keepExecutions: boolean): Promise<void> {
    const service = this.#service();
    service.store.require(id);
    await service.triggers.onDeleted(id);
    service.store.delete(id);
    if (!keepExecutions) service.executions.deleteForWorkflow(id);
    service.auditLog.record("workflow_deleted", { workflowId: id });
  }

  /** An inactive copy with fresh webhook ids and no static data. */
  duplicate(id: string, name: string | undefined): WorkflowFile {
    const store = this.#service().store;
    const source = store.require(id);
    return store.create({
      ...source,
      name: name?.trim() ? name : `${source.name} (copy)`,
      nodes: freshWebhookIds(source.nodes),
      staticData: {},
    });
  }

  /** Turns the triggers on or off; switched off, its running executions may be stopped too. */
  async setActive(id: string, active: boolean, cancelRunning: boolean, host: string | undefined) {
    const service = this.#service();
    await service.started;
    service.store.require(id);
    if (active) {
      await service.triggers.activate(id);
    } else {
      await service.triggers.deactivate(id);
      if (cancelRunning) {
        for (const executionId of service.manager.runningIds()) {
          if (service.executions.get(executionId)?.workflowId === id) service.manager.stop(executionId);
        }
      }
    }
    return service.triggers.activation(id, webhookBase(service, this.#ctx, host));
  }

  /** Listens 120 s for a test call to the node's webhook, with the editor's unsaved state. */
  listenTestWebhook(id: string, nodeName: string, editorWorkflow: Record<string, unknown> | undefined, host: string | undefined) {
    const service = this.#service();
    const saved = service.store.require(id);
    const workflow = editorState(saved, editorWorkflow);
    // The editor's nodes may lack a webhook id until saved: the saved one, or their own id.
    const savedIds = new Map(saved.nodes.map((node) => [node.id, node.webhookId]));
    const listening = { ...workflow, nodes: workflow.nodes.map((node) => (node.webhookId ? node : { ...node, webhookId: savedIds.get(node.id) ?? node.id })) };
    const { path, expiresAt } = service.triggers.testWebhooks.register(listening, nodeName);
    return { testUrl: `${webhookBase(service, this.#ctx, host)}/webhook-test/${path}`, expiresAt };
  }

  /** The test webhook the workflow listens on, if any. */
  testWebhook(id: string, host: string | undefined) {
    const service = this.#service();
    const listener = service.triggers.testWebhooks.of(id);
    return listener ? { testUrl: `${webhookBase(service, this.#ctx, host)}/webhook-test/${listener.path}`, expiresAt: listener.expiresAt } : {};
  }

  stopTestWebhooks(id: string): void {
    this.#service().triggers.testWebhooks.unregister(id);
  }

  /** A manual run of the editor's state; with a destination and an earlier run, clean ancestors keep that run's data (02 §12). */
  run(id: string, body: z.infer<typeof RunBody>): string {
    const service = this.#service();
    const workflow = editorState(service.store.require(id), body.workflow);
    const pinData = (body.pinData as Record<string, Item[]> | undefined) ?? workflow.pinData;
    const startItems = asItems(body.startItems);
    const { destinationNode, triggerNode, previousExecutionId } = body;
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
    service.auditLog.record("manual_run", { workflowId: id, executionId });
    return executionId;
  }

  versions(id: string, limit: number) {
    const store = this.#service().store;
    store.require(id);
    return store.versions.list(id, limit);
  }

  /** An earlier version saved as the newest, with source `restore`; it keeps the workflow's active state (08 §2). */
  async restore(id: string, fromVersionId: string, currentVersionId: string): Promise<WorkflowFile> {
    const service = this.#service();
    const current = service.store.require(id);
    const earlier = this.version(id, fromVersionId);
    const saved = service.store.save({ ...earlier, id, active: current.active }, currentVersionId, "restore");
    service.auditLog.record("workflow_saved", { workflowId: id, data: { versionId: saved.versionId, source: "restore", from: fromVersionId } });
    await service.triggers.onSaved(saved);
    return saved;
  }

  version(id: string, versionId: string): WorkflowFile {
    const workflow = versionId.length <= 128 ? this.#service().store.versions.get(id, versionId) : undefined;
    if (!workflow) throw new ApiError("not_found", "Version not found");
    return workflow;
  }

  /** The workflow as a JSON file, credentials as `{ id, name }` only; n8n's format names the node types it has no match for. */
  exportFile(id: string, format: "n8n" | "pi"): { fileName: string; text: string; unmapped: string[] } {
    const service = this.#service();
    const workflow = service.store.require(id);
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
    service.auditLog.record("workflow_exported", { workflowId: id, data: { format } });
    return {
      fileName: `${workflow.name.replace(/[^\w.-]+/g, "_") || "workflow"}${format === "n8n" ? ".n8n" : ""}.json`,
      text: `${JSON.stringify(body, null, 2)}\n`,
      unmapped,
    };
  }
}

/** The editor's unsaved state in place of the saved workflow; its structure is checked first. */
function editorState(saved: WorkflowFile, value: Record<string, unknown> | undefined): WorkflowFile {
  if (!value) return saved;
  const candidate = { ...(value as unknown as WorkflowFile), id: saved.id, schemaVersion: 1 as const, active: saved.active };
  const structural = checkWorkflowStructure(candidate);
  const first = structural[0];
  if (first) throw new ApiError("validation_failed", first.message, { issues: structural });
  return candidate;
}

function asItems(value: unknown[] | undefined): Item[] | undefined {
  return value?.map((entry) => (entry && typeof entry === "object" && "json" in entry ? (entry as Item) : { json: (entry ?? {}) as Record<string, unknown> }));
}

/** Webhook ids must stay unique across workflows: a copy or an import gets fresh ones. */
function freshWebhookIds<T extends { webhookId?: unknown }>(nodes: T[]): T[] {
  return nodes.map((node) => (typeof node.webhookId === "string" ? { ...node, webhookId: newId() } : node));
}
