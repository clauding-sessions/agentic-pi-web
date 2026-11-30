// [agentic-fork] Insights (plan §7, 08 §6 `GET /api/workflows/insights`): runs, failure rate, run
// time, cost per workflow and model, top errors and the builder's cost over a time range. Pure
// reads of workflows.db plus the builder sessions' usage lines; nothing is cached or stored.

import { readFileSync, statSync } from "fs";
import type { DatabaseSync } from "node:sqlite";

export interface InsightsQuery {
  from: string;
  to: string;
  workflowId?: string;
  /** Include builder test runs and evaluations (default: only real runs). */
  includeTests?: boolean;
}

export interface InsightsTotals {
  runs: number;
  success: number;
  failed: number;
  canceled: number;
  failureRate: number;
  avgRuntimeMs: number;
  p95RuntimeMs: number;
  costUsd: number;
  tokens: number;
}

export interface InsightsReport {
  from: string;
  to: string;
  totals: InsightsTotals;
  /** The same totals for the range just before, for the trend arrows. */
  previous: InsightsTotals;
  days: { day: string; runs: number; failed: number; costUsd: number }[];
  workflows: { workflowId: string; name: string; runs: number; failed: number; avgRuntimeMs: number; costUsd: number; tokens: number }[];
  models: { provider: string; modelId: string; runs: number; costUsd: number; tokens: number }[];
  errors: { message: string; node?: string; workflowId: string; workflowName: string; count: number; lastAt: string }[];
  modes: Record<string, number>;
  builder: { sessions: number; costUsd: number; tokens: number };
}

const FINISHED = ["success", "error", "canceled", "crashed"];
const MAX_SESSION_FILE_BYTES = 50 * 1024 * 1024;

interface Row {
  id: string;
  workflow_id: string;
  workflow_name: string;
  mode: string;
  status: string;
  started_at: string | null;
  stopped_at: string | null;
  created_at: string;
  cost_usd: number;
  tokens_input: number;
  tokens_output: number;
  error_message: string | null;
  error_node: string | null;
}

function runtime(row: Row): number | undefined {
  if (!row.started_at || !row.stopped_at) return undefined;
  const ms = Date.parse(row.stopped_at) - Date.parse(row.started_at);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

function percentile(sorted: number[], fraction: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))];
}

function totalsOf(rows: Row[]): InsightsTotals {
  const finished = rows.filter((row) => FINISHED.includes(row.status));
  const failed = finished.filter((row) => row.status === "error" || row.status === "crashed").length;
  const times = finished.map(runtime).filter((ms): ms is number => ms !== undefined).sort((a, b) => a - b);
  return {
    runs: finished.length,
    success: finished.filter((row) => row.status === "success").length,
    failed,
    canceled: finished.filter((row) => row.status === "canceled").length,
    failureRate: finished.length ? failed / finished.length : 0,
    avgRuntimeMs: times.length ? Math.round(times.reduce((sum, ms) => sum + ms, 0) / times.length) : 0,
    p95RuntimeMs: percentile(times, 0.95),
    costUsd: rows.reduce((sum, row) => sum + (row.cost_usd ?? 0), 0),
    tokens: rows.reduce((sum, row) => sum + (row.tokens_input ?? 0) + (row.tokens_output ?? 0), 0),
  };
}

function selectRows(db: DatabaseSync, from: string, to: string, query: InsightsQuery): Row[] {
  const where = ["created_at >= ?", "created_at < ?"];
  const params: string[] = [from, to];
  if (query.workflowId) {
    where.push("workflow_id = ?");
    params.push(query.workflowId);
  }
  if (!query.includeTests) where.push("mode NOT IN ('builder_test', 'evaluation')");
  return db.prepare(`SELECT id, workflow_id, workflow_name, mode, status, started_at, stopped_at, created_at, cost_usd, tokens_input, tokens_output, error_message, error_node
    FROM executions WHERE ${where.join(" AND ")}`).all(...params) as unknown as Row[];
}

/** Cost and tokens of the builder sessions' assistant messages inside the range (10 §6 "Builder"). */
function builderUsage(db: DatabaseSync, from: number, to: number, workflowId?: string): InsightsReport["builder"] {
  const rows = (workflowId
    ? db.prepare("SELECT session_path FROM builder_sessions WHERE workflow_id = ?").all(workflowId)
    : db.prepare("SELECT session_path FROM builder_sessions").all()) as { session_path: string }[];
  const result = { sessions: 0, costUsd: 0, tokens: 0 };
  for (const { session_path: path } of rows) {
    let text: string;
    try {
      if (statSync(path).size > MAX_SESSION_FILE_BYTES) continue;
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    let used = false;
    for (const line of text.split("\n")) {
      if (!line.includes('"assistant"')) continue;
      let entry: { type?: string; timestamp?: string; message?: { role?: string; timestamp?: number; usage?: { input?: number; output?: number; cost?: { total?: number } } } };
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry.type !== "message" || entry.message?.role !== "assistant" || !entry.message.usage) continue;
      const at = entry.timestamp ? Date.parse(entry.timestamp) : entry.message.timestamp ?? NaN;
      if (!Number.isFinite(at) || at < from || at >= to) continue;
      used = true;
      result.costUsd += entry.message.usage.cost?.total ?? 0;
      result.tokens += (entry.message.usage.input ?? 0) + (entry.message.usage.output ?? 0);
    }
    if (used) result.sessions += 1;
  }
  return result;
}

export function computeInsights(db: DatabaseSync, query: InsightsQuery): InsightsReport {
  const fromMs = Date.parse(query.from);
  const toMs = Date.parse(query.to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) throw Object.assign(new Error("from and to must be ISO times with from before to"), { code: "invalid_request" });
  const from = new Date(fromMs).toISOString();
  const to = new Date(toMs).toISOString();
  const rows = selectRows(db, from, to, query);
  const previousRows = selectRows(db, new Date(fromMs - (toMs - fromMs)).toISOString(), from, query);

  const days = new Map<string, { day: string; runs: number; failed: number; costUsd: number }>();
  for (let at = Date.UTC(new Date(fromMs).getUTCFullYear(), new Date(fromMs).getUTCMonth(), new Date(fromMs).getUTCDate()); at < toMs && days.size < 400; at += 86_400_000) {
    const day = new Date(at).toISOString().slice(0, 10);
    days.set(day, { day, runs: 0, failed: 0, costUsd: 0 });
  }
  const workflows = new Map<string, InsightsReport["workflows"][number] & { times: number[] }>();
  const errors = new Map<string, InsightsReport["errors"][number]>();
  const modes: Record<string, number> = {};
  for (const row of rows) {
    modes[row.mode] = (modes[row.mode] ?? 0) + 1;
    const finished = FINISHED.includes(row.status);
    const failed = row.status === "error" || row.status === "crashed";
    const day = days.get(row.created_at.slice(0, 10));
    if (day) {
      if (finished) day.runs += 1;
      if (failed) day.failed += 1;
      day.costUsd += row.cost_usd ?? 0;
    }
    const entry = workflows.get(row.workflow_id) ?? { workflowId: row.workflow_id, name: row.workflow_name, runs: 0, failed: 0, avgRuntimeMs: 0, costUsd: 0, tokens: 0, times: [] };
    entry.name = row.workflow_name;
    if (finished) entry.runs += 1;
    if (failed) entry.failed += 1;
    entry.costUsd += row.cost_usd ?? 0;
    entry.tokens += (row.tokens_input ?? 0) + (row.tokens_output ?? 0);
    const ms = finished ? runtime(row) : undefined;
    if (ms !== undefined) entry.times.push(ms);
    workflows.set(row.workflow_id, entry);
    if (failed) {
      const message = (row.error_message ?? (row.status === "crashed" ? "Crashed" : "Error")).replace(/\s+/g, " ").slice(0, 240);
      const key = `${row.workflow_id}\u0000${row.error_node ?? ""}\u0000${message}`;
      const error = errors.get(key) ?? { message, ...(row.error_node ? { node: row.error_node } : {}), workflowId: row.workflow_id, workflowName: row.workflow_name, count: 0, lastAt: row.created_at };
      error.count += 1;
      if (row.created_at > error.lastAt) error.lastAt = row.created_at;
      errors.set(key, error);
    }
  }

  const modelWhere = ["e.created_at >= ?", "e.created_at < ?"];
  const modelParams: string[] = [from, to];
  if (query.workflowId) {
    modelWhere.push("e.workflow_id = ?");
    modelParams.push(query.workflowId);
  }
  if (!query.includeTests) modelWhere.push("e.mode NOT IN ('builder_test', 'evaluation')");
  const models = (db.prepare(`SELECT COALESCE(r.provider, '') AS provider, COALESCE(r.model_id, '') AS modelId, COUNT(*) AS runs,
      SUM(r.cost_usd) AS costUsd, SUM(r.tokens_input + r.tokens_output) AS tokens
    FROM execution_agent_runs r JOIN executions e ON e.id = r.execution_id
    WHERE ${modelWhere.join(" AND ")} GROUP BY provider, modelId ORDER BY costUsd DESC, runs DESC`).all(...modelParams) as unknown as InsightsReport["models"])
    .map((model) => ({ ...model, costUsd: model.costUsd ?? 0, tokens: model.tokens ?? 0 }));

  return {
    from,
    to,
    totals: totalsOf(rows),
    previous: totalsOf(previousRows),
    days: [...days.values()],
    workflows: [...workflows.values()]
      .map(({ times, ...entry }) => ({ ...entry, avgRuntimeMs: times.length ? Math.round(times.reduce((sum, ms) => sum + ms, 0) / times.length) : 0 }))
      .sort((left, right) => right.costUsd - left.costUsd || right.runs - left.runs),
    models,
    errors: [...errors.values()].sort((left, right) => right.count - left.count || right.lastAt.localeCompare(left.lastAt)).slice(0, 20),
    modes,
    builder: builderUsage(db, fromMs, toMs, query.workflowId),
  };
}
