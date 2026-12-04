// What every workflow route shares: the error shape the editor reads
// (`{ error, code, details? }`, Pi Web's lib/workflows/api.ts), the
// workflow answer (`{ workflow, issues, activation, manager, … }`) and the
// list rows. Engine errors carry messages written for the user; anything
// else goes to the central handler, which logs it and answers "Internal error" (S11).
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { FileScope } from "@pi2web/files";
import { publicListenerUrl, type AppEnv, type ServerContext } from "@pi2web/server";
import { WorkflowError, type WorkflowService } from "@pi2web/workflows";
import { WorkflowStoreError, type IndexedWorkflow } from "@pi2web/workflows/store";
import { configuredBaseUrl, publicBaseUrl } from "@pi2web/workflows/triggers/urls";
import { isValidId } from "@pi2web/workflows/ids";
import type { EditorOptions } from "./editor-options.ts";
import type { AgentProfiles } from "./host.ts";
import type { ExecutionStatus, WorkflowFile } from "@pi2web/workflows";

export type Ctx = Context<AppEnv>;

/** What the route files share: the service (throws 503 while it is unavailable), the file scope, the server. */
export interface RouteDeps {
  service(): WorkflowService;
  /** The health status: the service's, or why it could not start. */
  status(): string;
  scope: FileScope;
  options: EditorOptions;
  ctx: ServerContext;
  profiles?: AgentProfiles | undefined;
  skills?: SkillList | undefined;
}

/** The skills a session in `cwd` loads (the settings module's lister, handed over in src/modules.ts). */
export type SkillList = (cwd: string) => Promise<{ name: string; description?: string }[]>;

const STATUS_BY_CODE: Record<string, ContentfulStatusCode> = {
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

/** A refusal in the editor's shape: a short message, a code it can branch on, and optional details. */
export class ApiError extends Error {
  readonly code: string;
  readonly status: ContentfulStatusCode;
  readonly details: unknown;

  constructor(code: string, message: string, status?: ContentfulStatusCode, details?: unknown) {
    super(message);
    this.code = code;
    this.status = status ?? STATUS_BY_CODE[code] ?? 400;
    this.details = details;
  }
}

export function apiError(c: Ctx, code: string, message: string, status?: ContentfulStatusCode, details?: unknown): Response {
  return c.json({ error: message, code, ...(details !== undefined ? { details } : {}) }, status ?? STATUS_BY_CODE[code] ?? 400);
}

/** Engine and store errors become answers; anything else is rethrown for the central handler. */
export function errorAnswer(c: Ctx, error: unknown): Response {
  if (error instanceof HTTPException) throw error;
  if (error instanceof ApiError) return apiError(c, error.code, error.message, error.status, error.details);
  if (error instanceof WorkflowStoreError) return apiError(c, error.code, error.message, error.status as ContentfulStatusCode, error.details);
  if (error instanceof WorkflowError) {
    if (error.code === "queue_full") c.header("Retry-After", "30");
    const details = (error as { details?: unknown }).details;
    return apiError(c, error.code, error.message, undefined, details);
  }
  throw error;
}

/** Wraps a handler so engine errors answer in the editor's shape. */
export function handled(work: (c: Ctx) => Response | Promise<Response>) {
  return async (c: Ctx): Promise<Response> => {
    try {
      return await work(c);
    } catch (error) {
      return errorAnswer(c, error);
    }
  };
}

/** A path id (workflow, execution, run): ids are `[A-Za-z0-9_-]{1,64}`; anything else is not found. */
export function idParam(c: Ctx, name: string, what = "Not found"): string {
  const value = c.req.param(name);
  if (!value || !isValidId(value)) throw new ApiError("not_found", what, 404);
  return value;
}

/**
 * The base of public links (webhook, form, chat, resume): P2W_PUBLIC_URL, then the setting, else the
 * public listener as the admin page reaches it (W1); "" while the listener is off.
 */
export function webhookBase(service: WorkflowService, request: Request | undefined, ctx: ServerContext): string {
  const configured = configuredBaseUrl(service.settings.get().publicUrl);
  if (configured) return configured;
  return ctx.publicAddress ? publicListenerUrl(ctx.publicAddress, request?.headers.get("host") ?? undefined) : "";
}

/** The admin UI's own origin as the request reached it (an OAuth2 redirect comes back here, behind the login). */
export function adminBase(request: Request): string {
  return publicBaseUrl(request, undefined, {});
}

/** The editor's view of the trigger manager: passive banner, lock owner. */
export function managerState(service: WorkflowService): { status: string; lockOwnerPid?: number } {
  return { status: service.triggers.status, ...(service.triggers.lockOwnerPid !== undefined ? { lockOwnerPid: service.triggers.lockOwnerPid } : {}) };
}

/** `{ workflow, issues, scope, activation, manager, webhookBaseUrl, testWebhook? }`. */
export function workflowBody(service: WorkflowService, workflow: WorkflowFile, ctx: ServerContext, request?: Request): Record<string, unknown> {
  const trust = service.store.trustIssue(workflow.id);
  const issues = [...(trust ? [trust] : []), ...service.validate(workflow)];
  const location = service.store.scopeOf(workflow.id);
  const base = webhookBase(service, request, ctx);
  const state = service.triggers.activation(workflow.id, base);
  const testWebhook = service.triggers.testWebhookOf(workflow.id);
  return {
    workflow,
    issues,
    scope: location?.scope ?? "global",
    ...(location?.projectCwd ? { projectCwd: location.projectCwd } : {}),
    activation: { ...state, active: workflow.active },
    manager: managerState(service),
    webhookBaseUrl: base,
    ...(testWebhook ? { testWebhook } : {}),
  };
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

/** A comma list of allowed values (`?status=error,crashed`); undefined when none is left. */
export function parseList<T extends string>(value: string | undefined, allowed: readonly T[]): T[] | undefined {
  if (!value) return undefined;
  const items = value.split(",").map((item) => item.trim()).filter((item): item is T => (allowed as readonly string[]).includes(item));
  return items.length ? items : undefined;
}
