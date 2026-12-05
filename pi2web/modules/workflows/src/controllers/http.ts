// What every workflow route shares: the error shape the editor reads
// (`{ error, code, details? }`, Pi Web's lib/workflows/api.ts) and the
// statuses of its codes. Engine errors carry messages written for the user;
// anything else goes to the central handler, which logs it and answers
// "Internal error" (S11).
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "@pi2web/server";
import { WorkflowError } from "@pi2web/workflows";
import { isValidId } from "@pi2web/workflows/ids";
import { WorkflowStoreError } from "@pi2web/workflows/store";
import { publicBaseUrl } from "@pi2web/workflows/triggers/urls";
import { ApiError } from "../services/api-error.ts";

export type Ctx = Context<AppEnv>;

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
  trust_unreadable: 409,
  folder_busy: 409,
  profile_exists: 409,
  profiles_unavailable: 503,
  backup_failed: 409,
  execution_not_waiting: 409,
  evaluation_running: 409,
  not_retryable: 409,
  no_execution_data: 409,
  prompt_rejected: 502,
};

export function apiError(c: Ctx, code: string, message: string, status?: ContentfulStatusCode, details?: unknown): Response {
  return c.json({ error: message, code, ...(details !== undefined ? { details } : {}) }, status ?? STATUS_BY_CODE[code] ?? 400);
}

/** Engine and store errors become answers; anything else is rethrown for the central handler. */
export function errorAnswer(c: Ctx, error: unknown): Response {
  if (error instanceof HTTPException) throw error;
  if (error instanceof ApiError) return apiError(c, error.code, error.message, undefined, error.details);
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
  if (!value || !isValidId(value)) throw new ApiError("not_found", what);
  return value;
}

/** The admin UI's own origin as the request reached it (an OAuth2 redirect comes back here, behind the login). */
export function adminBase(request: Request): string {
  return publicBaseUrl(request, undefined, {});
}

/** The host the request came to, for the public links of the workflow answer. */
export function requestHost(c: Ctx): string | undefined {
  return c.req.header("host") ?? undefined;
}

/** A comma list of allowed values (`?status=error,crashed`); undefined when none is left. */
export function parseList<T extends string>(value: string | undefined, allowed: readonly T[]): T[] | undefined {
  if (!value) return undefined;
  const items = value.split(",").map((item) => item.trim()).filter((item): item is T => (allowed as readonly string[]).includes(item));
  return items.length ? items : undefined;
}
