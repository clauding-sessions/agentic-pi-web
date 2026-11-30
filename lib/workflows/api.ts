// [agentic-fork] Helpers shared by the /api/workflows routes (08-api.md §1).

import { NextResponse } from "next/server";
import { WorkflowError } from "./errors";
import type { WorkflowService } from "./service";
import type { IndexedWorkflow } from "./store";
import type { ActivationState } from "./triggers/manager";
import { publicBaseUrl } from "./triggers/urls";
import type { ExecutionStatus, WorkflowFile } from "./types";

export const NO_STORE = { "Cache-Control": "no-store" } as const;

const STATUS_BY_CODE: Record<string, number> = {
  not_found: 404,
  version_conflict: 409,
  validation_failed: 422,
  activation_failed: 422,
  invalid_request: 400,
  manager_passive: 409,
  manager_unavailable: 503,
  queue_full: 503,
  execution_not_running: 409,
  cwd_not_allowed: 403,
  credential_in_use: 409,
  credential_name_taken: 409,
  credential_decrypt_failed: 422,
  credential_key_invalid: 500,
  missing_credential: 404,
  project_not_trusted: 403,
};

export function apiError(code: string, message: string, status = STATUS_BY_CODE[code] ?? 400, details?: unknown): NextResponse {
  return NextResponse.json({ error: message, code, ...(details !== undefined ? { details } : {}) }, { status, headers: NO_STORE });
}

/**
 * Errors are recognised by shape, not `instanceof`: Turbopack bundles each route on its own, and
 * the service on globalThis may have been built by another route's copy of these classes.
 */
function errorShape(error: unknown): { name: string; code: string; message: string; status?: number; details?: unknown } | null {
  if (!error || typeof error !== "object") return null;
  const record = error as { name?: unknown; code?: unknown; message?: unknown; status?: unknown; details?: unknown };
  if ((record.name !== "WorkflowStoreError" && record.name !== "WorkflowError") || typeof record.code !== "string") return null;
  return {
    name: record.name,
    code: record.code,
    message: typeof record.message === "string" ? record.message : record.code,
    ...(typeof record.status === "number" ? { status: record.status } : {}),
    ...(record.details !== undefined ? { details: record.details } : {}),
  };
}

/** Maps thrown errors to the route error shape; unknown errors become 500. */
export function errorResponse(error: unknown): NextResponse {
  const shape = errorShape(error);
  if (shape?.name === "WorkflowStoreError") return apiError(shape.code, shape.message, shape.status, shape.details);
  if (shape) {
    const headers = shape.code === "queue_full" ? { ...NO_STORE, "Retry-After": "30" } : NO_STORE;
    return NextResponse.json({ error: shape.message, code: shape.code }, { status: STATUS_BY_CODE[shape.code] ?? 400, headers });
  }
  console.error("[workflow] route failed:", error);
  return apiError("internal_error", error instanceof Error ? error.message : String(error), 500);
}

export async function readJsonBody(request: Request, maxBytes = 16 * 1024 * 1024): Promise<Record<string, unknown>> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > maxBytes) throw new WorkflowError("invalid_request", "Request body is too large");
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > maxBytes) throw new WorkflowError("invalid_request", "Request body is too large");
    body = text ? JSON.parse(text) : {};
  } catch (error) {
    if (error instanceof WorkflowError) throw error;
    throw new WorkflowError("invalid_request", "Request body must be JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new WorkflowError("invalid_request", "Request body must be a JSON object");
  return body as Record<string, unknown>;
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

export function listItems(service: WorkflowService, rows: IndexedWorkflow[]): WorkflowListItem[] {
  const last = service.executions.lastExecutions();
  const cost = service.executions.costSince(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString());
  return rows.map((row) => ({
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
    ...(last.get(row.id) ? { lastExecution: last.get(row.id)! } : {}),
    cost7dUsd: cost.get(row.id) ?? 0,
    ...(row.active ? (() => {
      const error = service.triggers.activation(row.id).error;
      return error ? { activationError: error } : {};
    })() : {}),
  }));
}

export type { ActivationState };

export function webhookBase(service: WorkflowService, request: Request | undefined): string {
  return publicBaseUrl(request, service.settings.get().publicUrl);
}

/** The editor's view of the trigger manager: passive banner, lock owner. */
export function managerState(service: WorkflowService): { status: string; lockOwnerPid?: number } {
  return { status: service.triggers.status, ...(service.triggers.lockOwnerPid !== undefined ? { lockOwnerPid: service.triggers.lockOwnerPid } : {}) };
}

/** `{ workflow, issues, activation, manager }`; activation failures recorded by the trigger manager included. */
export function workflowResponse(service: WorkflowService, workflow: WorkflowFile, init?: ResponseInit, request?: Request): NextResponse {
  const trust = service.store.trustIssue(workflow.id);
  const issues = [...(trust ? [trust] : []), ...service.validate(workflow)];
  const location = service.store.scopeOf(workflow.id);
  const state = service.triggers.activation(workflow.id, webhookBase(service, request));
  const testWebhook = service.triggers.testWebhookOf(workflow.id);
  return NextResponse.json({
    workflow,
    issues,
    scope: location?.scope ?? "global",
    ...(location?.projectCwd ? { projectCwd: location.projectCwd } : {}),
    activation: { ...state, active: workflow.active },
    manager: managerState(service),
    webhookBaseUrl: webhookBase(service, request),
    ...(testWebhook ? { testWebhook } : {}),
  }, { ...init, headers: { ...NO_STORE, ...(init?.headers ?? {}) } });
}

export function parseList<T extends string>(value: string | null, allowed: readonly T[]): T[] | undefined {
  if (!value) return undefined;
  const items = value.split(",").map((item) => item.trim()).filter((item): item is T => (allowed as readonly string[]).includes(item));
  return items.length ? items : undefined;
}

/**
 * A project folder a workflow may live in: inside Pi Web's allowed folders and trusted
 * (12 §4). Returns the resolved path.
 */
export async function allowedProject(cwd: string, service: WorkflowService): Promise<string> {
  const path = (await import("path")).resolve(cwd.trim());
  await service.assertCwdAllowed(path);
  if (!service.store.isTrusted(path)) throw new WorkflowError("project_not_trusted", `The project ${path} is not trusted; trust it first`);
  return path;
}
