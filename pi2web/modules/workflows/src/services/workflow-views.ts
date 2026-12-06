// What the editor reads of a workflow: the workflow answer
// (`{ workflow, issues, activation, manager, … }`), the list rows and the base
// of its public links.
import { publicListenerUrl, type ServerContext } from "@pi2web/server";
import type { ExecutionStatus, WorkflowFile, WorkflowService } from "@pi2web/workflows";
import type { IndexedWorkflow } from "@pi2web/workflows/store";
import { publicLinkNodes } from "@pi2web/workflows/triggers/public-links";
import { configuredBaseUrl } from "@pi2web/workflows/triggers/urls";

/**
 * The base of public links (webhook, form, chat, resume): P2W_PUBLIC_URL, then the setting, else the
 * public listener at the host the admin page reached (W1); "" while the listener is off.
 */
export function webhookBase(service: WorkflowService, ctx: ServerContext, host?: string): string {
  const configured = configuredBaseUrl(service.settings.get().publicUrl);
  if (configured) return configured;
  return ctx.publicAddress ? publicListenerUrl(ctx.publicAddress, host) : "";
}

/** The editor's view of the trigger manager: passive banner, lock owner. */
export function managerState(service: WorkflowService): { status: string; lockOwnerPid?: number } {
  return { status: service.triggers.status, ...(service.triggers.lockOwnerPid !== undefined ? { lockOwnerPid: service.triggers.lockOwnerPid } : {}) };
}

/** `{ workflow, issues, scope, activation, manager, webhookBaseUrl, unreachableNodes?, testWebhook? }`; `unreachableNodes`: nodes whose public link stays empty (T9.4/7). */
export function workflowBody(service: WorkflowService, workflow: WorkflowFile, ctx: ServerContext, host?: string): Record<string, unknown> {
  const trust = service.store.trustIssue(workflow.id);
  const issues = [...(trust ? [trust] : []), ...service.validate(workflow)];
  const location = service.store.scopeOf(workflow.id);
  const base = webhookBase(service, ctx, host);
  const state = service.triggers.activation(workflow.id, base);
  const testWebhook = service.triggers.testWebhooks.of(workflow.id);
  return {
    workflow,
    issues,
    scope: location?.scope ?? "global",
    ...(location?.projectCwd ? { projectCwd: location.projectCwd } : {}),
    activation: { ...state, active: workflow.active },
    manager: managerState(service),
    webhookBaseUrl: base,
    ...(base ? {} : unreachable(service, workflow)),
    ...(testWebhook ? { testWebhook } : {}),
  };
}

function unreachable(service: WorkflowService, workflow: WorkflowFile): { unreachableNodes?: string[] } {
  const nodes = publicLinkNodes(workflow, service.registry);
  return nodes.length ? { unreachableNodes: nodes } : {};
}

export interface WorkflowListItem {
  id: string;
  name: string;
  active: boolean;
  tags: string[];
  scope: "global" | "project";
  projectCwd?: string;
  triggerTypes: string[];
  updatedAt: string;
  versionId: string;
  issueCount: number;
  lastExecution?: { id: string; status: ExecutionStatus; startedAt: string };
  cost7dUsd: number;
  activationError?: string;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function listItems(service: WorkflowService, rows: IndexedWorkflow[]): WorkflowListItem[] {
  const last = service.executions.lastExecutions();
  const cost = service.executions.costSince(new Date(Date.now() - WEEK_MS).toISOString());
  return rows.map((row) => {
    const lastExecution = last.get(row.id);
    const activationError = row.active ? service.triggers.activation(row.id).error : undefined;
    return {
      id: row.id,
      name: row.name,
      active: row.active,
      tags: row.tags,
      scope: row.scope,
      ...(row.projectCwd ? { projectCwd: row.projectCwd } : {}),
      triggerTypes: row.triggerTypes,
      updatedAt: row.updatedAt,
      versionId: row.versionId,
      issueCount: row.issues.filter((issue) => issue.severity === "error").length,
      ...(lastExecution ? { lastExecution } : {}),
      cost7dUsd: cost.get(row.id) ?? 0,
      ...(activationError ? { activationError } : {}),
    };
  });
}

