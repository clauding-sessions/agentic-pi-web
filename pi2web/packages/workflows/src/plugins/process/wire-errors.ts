// Errors across the plugin process's connection (T9.5/3): a plugin's
// WorkflowError keeps its code, description, item and HTTP status, so the
// engine retries, reports and routes it as it did in the server's process.
import { isRecord } from "@pi2web/shared/is-record";
import { WorkflowError } from "../../errors.ts";
import type { WireError } from "./frames.ts";

const MAX_TEXT = 64 * 1024;
const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value.slice(0, MAX_TEXT) : fallback);

/** An error with what the engine reads from it; a plugin's plain Error keeps its `code` and `itemIndex` too. */
export function toWire(error: unknown): WireError {
  if (!(error instanceof Error)) return { name: "Error", message: text(String(error)) };
  const fields = error as Error & { code?: unknown; description?: unknown; itemIndex?: unknown; httpCode?: unknown; details?: unknown };
  return {
    name: error.name || "Error",
    message: text(error.message, String(error)),
    ...(error instanceof WorkflowError ? { workflowError: true as const } : {}),
    ...(typeof fields.code === "string" ? { code: fields.code } : {}),
    ...(typeof fields.description === "string" ? { description: text(fields.description) } : {}),
    ...(typeof fields.itemIndex === "number" ? { itemIndex: fields.itemIndex } : {}),
    ...(typeof fields.httpCode === "number" ? { httpCode: fields.httpCode } : {}),
    ...(fields.details !== undefined ? { details: plain(fields.details) } : {}),
    ...(error.stack ? { stack: text(error.stack) } : {}),
  };
}

/** The error the other side threw, of the same kind: a WorkflowError again, or an Error with the same fields. */
export function fromWire(wire: unknown): Error {
  const value = isRecord(wire) ? wire : {};
  const message = text(value.message, "The plugin process failed");
  const fields = {
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    ...(typeof value.itemIndex === "number" ? { itemIndex: value.itemIndex } : {}),
    ...(typeof value.httpCode === "number" ? { httpCode: value.httpCode } : {}),
    ...(value.details !== undefined ? { details: value.details } : {}),
  };
  let error: Error;
  if (value.workflowError === true && typeof value.code === "string") {
    error = new WorkflowError(value.code, message, fields);
  } else {
    error = Object.assign(new Error(message), typeof value.code === "string" ? { code: value.code } : {}, fields);
    error.name = text(value.name, "Error");
  }
  if (typeof value.stack === "string") error.stack = value.stack;
  return error;
}

/** Details that survive the trip: data only, nothing that cannot be cloned. */
function plain(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    return undefined;
  }
}
