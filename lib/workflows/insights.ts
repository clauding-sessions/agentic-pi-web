// [agentic-fork] Insights (plan §7, 08 §6 `GET /api/workflows/insights`): runs, failure rate, run
// time, cost per workflow and model, top errors and the builder's cost over a time range. Pure
// reads of workflows.db plus the builder sessions' usage lines; nothing is cached or stored.
// SQLite aggregates (sums, groups, the p95 by offset) over the created_at index, so a long range
// with many executions never loads its rows into JavaScript.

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

const RUNTIME_MS = "((julianday(stopped_at) - julianday(started_at)) * 86400000.0)";
const FINISHED_SQL = `status IN (${FINISHED.map((status) => `'${status}'`).join(", ")})`;
const FAILED_SQL = "status IN ('error', 'crashed')";

/** WHERE clause and parameters of a range (and optional workflow, tests or not). */
function scope(from: string, to: string, query: InsightsQuery, alias = ""): { where: string; params: string[] } {
  const column = (name: string) => (alias ? `${alias}.${name}` : name);
  const where = [`${column("created_at")} >= ?`, `${column("created_at")} < ?`];
  const params = [from, to];
  if (query.workflowId) {
    where.push(`${column("workflow_id")} = ?`);
    params.push(query.workflowId);
  }
  if (!query.includeTests) where.push(`${column("mode")} NOT IN ('builder_test', 'evaluation')`);
  return { where: where.join(" AND "), params };
}

/** The daily rollup of pruned executions (migration 7) whose day lies in the range. */
function rollupScope(from: string, to: string, query: InsightsQuery): { where: string; params: string[] } {
  const where = ["day >= ?", "day <= ?"];
  const params = [from.slice(0, 10), new Date(Date.parse(to) - 1).toISOString().slice(0, 10)];
  if (query.workflowId) {
    where.push("workflow_id = ?");
    params.push(query.workflowId);
  }
  if (!query.includeTests) where.push("mode NOT IN ('builder_test', 'evaluation')");
  return { where: where.join(" AND "), params };
}

function rollupTotals(db: DatabaseSync, from: string, to: string, query: InsightsQuery): { runs: number; success: number; failed: number; canceled: number; runtimeSum: number; runtimeCount: number; cost: number; tokens: number } {
  const { where, params } = rollupScope(from, to, query);
  const row = db.prepare(`SELECT SUM(runs) AS runs, SUM(success) AS success, SUM(failed) AS failed, SUM(canceled) AS canceled,
      SUM(runtime_sum) AS runtimeSum, SUM(runtime_count) AS runtimeCount, SUM(cost_usd) AS cost, SUM(tokens) AS tokens
    FROM insights_daily WHERE ${where}`).get(...params) as Record<string, number | null>;
  return { runs: row.runs ?? 0, success: row.success ?? 0, failed: row.failed ?? 0, canceled: row.canceled ?? 0, runtimeSum: row.runtimeSum ?? 0, runtimeCount: row.runtimeCount ?? 0, cost: row.cost ?? 0, tokens: row.tokens ?? 0 };
}

function totalsOf(db: DatabaseSync, from: string, to: string, query: InsightsQuery): InsightsTotals {
  const { where, params } = scope(from, to, query);
  const row = db.prepare(`SELECT
      SUM(CASE WHEN ${FINISHED_SQL} THEN 1 ELSE 0 END) AS runs,
      SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success,
      SUM(CASE WHEN ${FAILED_SQL} THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status = 'canceled' THEN 1 ELSE 0 END) AS canceled,
      AVG(CASE WHEN ${FINISHED_SQL} AND started_at IS NOT NULL AND stopped_at IS NOT NULL AND ${RUNTIME_MS} >= 0 THEN ${RUNTIME_MS} END) AS avgRuntime,
      SUM(CASE WHEN ${FINISHED_SQL} AND started_at IS NOT NULL AND stopped_at IS NOT NULL AND ${RUNTIME_MS} >= 0 THEN 1 ELSE 0 END) AS timed,
      SUM(cost_usd) AS cost, SUM(tokens_input + tokens_output) AS tokens
    FROM executions WHERE ${where}`).get(...params) as Record<string, number | null>;
  const rolled = rollupTotals(db, from, to, query);
  const runs = (row.runs ?? 0) + rolled.runs;
  const failed = (row.failed ?? 0) + rolled.failed;
  const timed = row.timed ?? 0;
  const runtimeCount = timed + rolled.runtimeCount;
  const runtimeSum = (row.avgRuntime ?? 0) * timed + rolled.runtimeSum;
  // The p95: the value at rank ceil(0.95 · n) of the sorted run times (of the kept executions).
  let p95 = 0;
  if (timed > 0) {
    const offset = Math.min(timed - 1, Math.max(0, Math.ceil(0.95 * timed) - 1));
    const hit = db.prepare(`SELECT ${RUNTIME_MS} AS ms FROM executions WHERE ${where} AND ${FINISHED_SQL} AND started_at IS NOT NULL AND stopped_at IS NOT NULL AND ${RUNTIME_MS} >= 0
      ORDER BY ms LIMIT 1 OFFSET ?`).get(...params, offset) as { ms: number } | undefined;
    p95 = Math.round(hit?.ms ?? 0);
  }
  return {
    runs,
    success: (row.success ?? 0) + rolled.success,
    failed,
    canceled: (row.canceled ?? 0) + rolled.canceled,
    failureRate: runs ? failed / runs : 0,
    avgRuntimeMs: runtimeCount ? Math.round(runtimeSum / runtimeCount) : 0,
    p95RuntimeMs: p95,
    costUsd: (row.cost ?? 0) + rolled.cost,
    tokens: (row.tokens ?? 0) + rolled.tokens,
  };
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
  const { where, params } = scope(from, to, query);

  const days = new Map<string, { day: string; runs: number; failed: number; costUsd: number }>();
  for (let at = Date.UTC(new Date(fromMs).getUTCFullYear(), new Date(fromMs).getUTCMonth(), new Date(fromMs).getUTCDate()); at < toMs && days.size < 400; at += 86_400_000) {
    const day = new Date(at).toISOString().slice(0, 10);
    days.set(day, { day, runs: 0, failed: 0, costUsd: 0 });
  }
  for (const row of db.prepare(`SELECT substr(created_at, 1, 10) AS day, SUM(CASE WHEN ${FINISHED_SQL} THEN 1 ELSE 0 END) AS runs,
      SUM(CASE WHEN ${FAILED_SQL} THEN 1 ELSE 0 END) AS failed, SUM(cost_usd) AS cost
    FROM executions WHERE ${where} GROUP BY day`).all(...params) as { day: string; runs: number; failed: number; cost: number | null }[]) {
    const day = days.get(row.day);
    if (day) Object.assign(day, { runs: row.runs, failed: row.failed, costUsd: row.cost ?? 0 });
  }
  const rolled = rollupScope(from, to, query);
  for (const row of db.prepare(`SELECT day, SUM(runs) AS runs, SUM(failed) AS failed, SUM(cost_usd) AS cost FROM insights_daily WHERE ${rolled.where} GROUP BY day`).all(...rolled.params) as { day: string; runs: number; failed: number; cost: number }[]) {
    const day = days.get(row.day);
    if (day) Object.assign(day, { runs: day.runs + row.runs, failed: day.failed + row.failed, costUsd: day.costUsd + row.cost });
  }

  // The newest name of each workflow in the range names its row.
  const workflows = (db.prepare(`SELECT workflow_id AS workflowId,
      (SELECT workflow_name FROM executions latest WHERE latest.workflow_id = e.workflow_id ORDER BY created_at DESC LIMIT 1) AS name,
      SUM(CASE WHEN ${FINISHED_SQL} THEN 1 ELSE 0 END) AS runs,
      SUM(CASE WHEN ${FAILED_SQL} THEN 1 ELSE 0 END) AS failed,
      AVG(CASE WHEN ${FINISHED_SQL} AND started_at IS NOT NULL AND stopped_at IS NOT NULL AND ${RUNTIME_MS} >= 0 THEN ${RUNTIME_MS} END) AS avgRuntime,
      SUM(cost_usd) AS cost, SUM(tokens_input + tokens_output) AS tokens
    FROM executions e WHERE ${where} GROUP BY workflow_id`).all(...params) as { workflowId: string; name: string; runs: number; failed: number; avgRuntime: number | null; cost: number | null; tokens: number | null }[])
    .map((row) => ({ workflowId: row.workflowId, name: row.name, runs: row.runs, failed: row.failed, avgRuntimeMs: Math.round(row.avgRuntime ?? 0), costUsd: row.cost ?? 0, tokens: row.tokens ?? 0 }));
  for (const row of db.prepare(`SELECT workflow_id AS workflowId, MAX(workflow_name) AS name, SUM(runs) AS runs, SUM(failed) AS failed, SUM(runtime_sum) AS runtimeSum,
      SUM(runtime_count) AS runtimeCount, SUM(cost_usd) AS cost, SUM(tokens) AS tokens FROM insights_daily WHERE ${rolled.where} GROUP BY workflow_id`).all(...rolled.params) as { workflowId: string; name: string; runs: number; failed: number; runtimeSum: number; runtimeCount: number; cost: number; tokens: number }[]) {
    const entry = workflows.find((existing) => existing.workflowId === row.workflowId);
    if (!entry) {
      workflows.push({ workflowId: row.workflowId, name: row.name, runs: row.runs, failed: row.failed, avgRuntimeMs: row.runtimeCount ? Math.round(row.runtimeSum / row.runtimeCount) : 0, costUsd: row.cost, tokens: row.tokens });
      continue;
    }
    // A weighted average of both parts (the kept part's count approximated by its runs).
    const keptRuns = entry.runs;
    entry.avgRuntimeMs = keptRuns + row.runtimeCount ? Math.round((entry.avgRuntimeMs * keptRuns + row.runtimeSum) / (keptRuns + row.runtimeCount)) : 0;
    entry.runs += row.runs;
    entry.failed += row.failed;
    entry.costUsd += row.cost;
    entry.tokens += row.tokens;
  }
  workflows.sort((left, right) => right.costUsd - left.costUsd || right.runs - left.runs);

  const errors = (db.prepare(`SELECT
      substr(replace(replace(replace(COALESCE(error_message, CASE WHEN status = 'crashed' THEN 'Crashed' ELSE 'Error' END), char(10), ' '), char(13), ' '), char(9), ' '), 1, 240) AS message,
      error_node AS node, workflow_id AS workflowId, MAX(workflow_name) AS workflowName, COUNT(*) AS count, MAX(created_at) AS lastAt
    FROM executions WHERE ${where} AND ${FAILED_SQL}
    GROUP BY workflow_id, error_node, message ORDER BY count DESC, lastAt DESC LIMIT 20`).all(...params) as { message: string; node: string | null; workflowId: string; workflowName: string; count: number; lastAt: string }[])
    .map((row) => ({ message: row.message.replace(/ +/g, " "), ...(row.node ? { node: row.node } : {}), workflowId: row.workflowId, workflowName: row.workflowName, count: row.count, lastAt: row.lastAt }));

  const modes: Record<string, number> = {};
  for (const row of db.prepare(`SELECT mode, COUNT(*) AS count FROM executions WHERE ${where} GROUP BY mode`).all(...params) as { mode: string; count: number }[]) modes[row.mode] = row.count;
  for (const row of db.prepare(`SELECT mode, SUM(runs) AS count FROM insights_daily WHERE ${rolled.where} GROUP BY mode`).all(...rolled.params) as { mode: string; count: number }[]) modes[row.mode] = (modes[row.mode] ?? 0) + row.count;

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
  for (const row of db.prepare(`SELECT provider, model_id AS modelId, SUM(runs) AS runs, SUM(cost_usd) AS costUsd, SUM(tokens) AS tokens
    FROM insights_daily_models WHERE ${rolled.where} GROUP BY provider, model_id`).all(...rolled.params) as InsightsReport["models"]) {
    const entry = models.find((model) => model.provider === row.provider && model.modelId === row.modelId);
    if (entry) {
      entry.runs += row.runs;
      entry.costUsd += row.costUsd;
      entry.tokens += row.tokens;
    } else {
      models.push({ provider: row.provider, modelId: row.modelId, runs: row.runs, costUsd: row.costUsd, tokens: row.tokens });
    }
  }
  models.sort((left, right) => right.costUsd - left.costUsd || right.runs - left.runs);

  return {
    from,
    to,
    totals: totalsOf(db, from, to, query),
    previous: totalsOf(db, new Date(fromMs - (toMs - fromMs)).toISOString(), from, query),
    days: [...days.values()],
    workflows,
    models,
    errors,
    modes,
    builder: builderUsage(db, fromMs, toMs, query.workflowId),
  };
}
