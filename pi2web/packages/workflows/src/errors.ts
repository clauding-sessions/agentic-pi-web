// Node and engine errors with machine-readable codes (02-engine.md §4, §7).

import type { NodeError } from "./types.ts";

/** Codes a retry would not change (02 §4). */
const NON_RETRYABLE = new Set([
  "canceled",
  "budget_exceeded",
  "invalid_parameter",
  "expression_error",
  "item_limit_exceeded",
  "loop_limit_exceeded",
  "node_not_found",
  "paired_item_unavailable",
  "unknown_node_type",
  "agent_profile_not_found",
  "model_not_found",
  "model_unavailable",
  "cwd_not_allowed",
  "subagents_disabled",
  "max_turns_reached",
  "dialog_requires_input",
  "worktree_failed",
  "type_conversion_failed",
  "stop_and_error",
]);

export class WorkflowError extends Error {
  readonly code: string;
  readonly description?: string;
  itemIndex?: number;
  readonly httpCode?: number;
  /** What the API answer carries besides the message (an activation's issues). */
  readonly details?: unknown;

  constructor(code: string, message: string, options: { description?: string; itemIndex?: number; httpCode?: number; details?: unknown; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "WorkflowError";
    this.code = code;
    if (options.description !== undefined) this.description = options.description;
    if (options.itemIndex !== undefined) this.itemIndex = options.itemIndex;
    if (options.httpCode !== undefined) this.httpCode = options.httpCode;
    if (options.details !== undefined) this.details = options.details;
  }
}

export function isRetryableError(error: unknown): boolean {
  if (error instanceof WorkflowError) return !NON_RETRYABLE.has(error.code);
  return true;
}

export function toNodeError(error: unknown): NodeError {
  if (error instanceof WorkflowError) {
    return {
      name: error.name,
      message: error.message,
      code: error.code,
      ...(error.description !== undefined ? { description: error.description } : {}),
      ...(error.itemIndex !== undefined ? { itemIndex: error.itemIndex } : {}),
      ...(error.httpCode !== undefined ? { httpCode: error.httpCode } : {}),
      ...(error.stack ? { stack: error.stack } : {}),
    };
  }
  if (error instanceof Error) {
    return { name: error.name || "Error", message: error.message || String(error), ...(error.stack ? { stack: error.stack } : {}) };
  }
  return { name: "Error", message: String(error) };
}

/** A node error without its stack, as the UI shows it by default (01 §4.1). */
export function publicNodeError(error: NodeError): NodeError {
  const rest = { ...error };
  delete rest.stack;
  return rest;
}

/** A value the code just wrote or checked; missing means a concurrent delete or a bug, never a user error. */
export function present<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new WorkflowError("internal_error", `${what} is missing`);
  return value;
}
