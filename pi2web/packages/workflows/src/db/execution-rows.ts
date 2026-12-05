// An execution row as SQLite returns it, its summary, the list cursor, and the owner check
// recovery uses.
import type { CustomData, ExecutionMode, ExecutionStatus, ExecutionSummary } from "../types.ts";
import { parseJson } from "./index.ts";

export interface ExecutionRow {
  id: string;
  workflow_id: string;
  workflow_version_id: string;
  workflow_name: string;
  mode: ExecutionMode;
  status: ExecutionStatus;
  trigger_node: string | null;
  created_at: string;
  started_at: string | null;
  stopped_at: string | null;
  wait_till: string | null;
  retry_of: string | null;
  retry_success_id: string | null;
  parent_execution_id: string | null;
  cost_usd: number;
  tokens_input: number;
  tokens_output: number;
  tokens_cache_read: number;
  error_message: string | null;
  error_node: string | null;
  custom_data: string | null;
  owner_pid: number | null;
  heartbeat_at: string | null;
}

export function toSummary(row: ExecutionRow): ExecutionSummary {
  const started = row.started_at ? Date.parse(row.started_at) : undefined;
  const stopped = row.stopped_at ? Date.parse(row.stopped_at) : undefined;
  const customData = parseJson<CustomData | null>(row.custom_data, null);
  return {
    id: row.id,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    workflowVersionId: row.workflow_version_id,
    mode: row.mode,
    status: row.status,
    ...(row.trigger_node ? { triggerNode: row.trigger_node } : {}),
    createdAt: row.created_at,
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.stopped_at ? { stoppedAt: row.stopped_at } : {}),
    ...(row.wait_till ? { waitTill: row.wait_till } : {}),
    ...(started !== undefined && stopped !== undefined ? { durationMs: stopped - started } : {}),
    ...(row.retry_of ? { retryOf: row.retry_of } : {}),
    ...(row.retry_success_id ? { retrySuccessId: row.retry_success_id } : {}),
    ...(row.parent_execution_id ? { parentExecutionId: row.parent_execution_id } : {}),
    costUsd: row.cost_usd,
    tokens: { input: row.tokens_input, output: row.tokens_output, cacheRead: row.tokens_cache_read, cacheWrite: 0 },
    ...(row.error_message ? { errorMessage: row.error_message } : {}),
    ...(row.error_node ? { errorNode: row.error_node } : {}),
    ...(customData && Object.keys(customData).length ? { customData } : {}),
  };
}

export function encodeCursor(row: { created_at: string; id: string }): string {
  return Buffer.from(JSON.stringify([row.created_at, row.id]), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined): [string, string] | undefined {
  if (!cursor) return undefined;
  const value = parseJson<unknown>(Buffer.from(cursor, "base64url").toString("utf8"), null);
  return Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === "string") ? value as [string, string] : undefined;
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
