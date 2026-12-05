// Evaluations (plan §2.1, P6): a workflow's test dataset in workflows.db, and runs
// that execute the saved workflow once per row (mode `evaluation`, one row at a time), read the
// metrics of its Evaluation nodes and average them. Runs live in evaluation_runs / _results.

import type { DatabaseSync } from "node:sqlite";
import { WorkflowError } from "./errors.ts";
import { newId } from "./ids.ts";
import { EVALUATION_NODE_TYPE, EVALUATION_TRIGGER_TYPE, rowItem } from "./nodes/evaluation.ts";
import type { RunResult } from "./engine/run-types.ts";
import type { WorkflowFile } from "./types.ts";

export const MAX_DATASET_ROWS = 500;
const MAX_DATASET_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 4000;

export interface EvaluationRow {
  name?: string;
  input: Record<string, unknown>;
  expected?: unknown;
}

export interface EvaluationRunSummary {
  id: string;
  workflowId: string;
  workflowVersionId: string;
  status: "running" | "success" | "error" | "canceled";
  createdAt: string;
  finishedAt?: string;
  rowCount: number;
  done: number;
  failed: number;
  metrics: Record<string, number>;
  costUsd: number;
  errorMessage?: string;
}

export interface EvaluationResult {
  rowIndex: number;
  executionId?: string;
  status: string;
  metrics: Record<string, number>;
  output?: string;
  errorMessage?: string;
}

/** Validates and normalizes a dataset: an array of rows with an `input` object and an optional `expected`. */
export function normalizeDataset(raw: unknown): EvaluationRow[] {
  if (!Array.isArray(raw)) throw new WorkflowError("invalid_request", "The dataset must be an array of rows");
  if (raw.length > MAX_DATASET_ROWS) throw new WorkflowError("invalid_request", `A dataset holds at most ${MAX_DATASET_ROWS} rows`);
  if (JSON.stringify(raw).length > MAX_DATASET_BYTES) throw new WorkflowError("invalid_request", "The dataset is larger than 2 MB");
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new WorkflowError("invalid_request", `Row ${index + 1} is not an object`);
    const record = entry as Record<string, unknown>;
    // A row without `input` is its own input (a flat table of fields).
    const hasInput = record.input && typeof record.input === "object" && !Array.isArray(record.input);
    const input = hasInput ? record.input as Record<string, unknown> : Object.fromEntries(Object.entries(record).filter(([key]) => key !== "expected" && key !== "name"));
    return {
      ...(typeof record.name === "string" && record.name.trim() ? { name: record.name.trim() } : {}),
      input,
      ...(record.expected !== undefined ? { expected: record.expected } : {}),
    };
  });
}

function parse<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export class EvaluationRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  dataset(workflowId: string): { rows: EvaluationRow[]; updatedAt?: string } {
    const row = this.db.prepare("SELECT rows, updated_at FROM evaluation_datasets WHERE workflow_id = ?").get(workflowId) as { rows: string; updated_at: string } | undefined;
    return row ? { rows: parse<EvaluationRow[]>(row.rows, []), updatedAt: row.updated_at } : { rows: [] };
  }

  saveDataset(workflowId: string, raw: unknown): { rows: EvaluationRow[]; updatedAt: string } {
    const rows = normalizeDataset(raw);
    const updatedAt = new Date().toISOString();
    this.db.prepare(`INSERT INTO evaluation_datasets (workflow_id, rows, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(workflow_id) DO UPDATE SET rows = excluded.rows, updated_at = excluded.updated_at`).run(workflowId, JSON.stringify(rows), updatedAt);
    return { rows, updatedAt };
  }

  private summary(row: Record<string, unknown>): EvaluationRunSummary {
    const counts = this.db.prepare(`SELECT COUNT(*) AS done, SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS failed FROM evaluation_results WHERE run_id = ?`).get(String(row.id)) as { done: number; failed: number | null };
    return {
      id: String(row.id),
      workflowId: String(row.workflow_id),
      workflowVersionId: String(row.workflow_version_id),
      status: row.status as EvaluationRunSummary["status"],
      createdAt: String(row.created_at),
      ...(row.finished_at ? { finishedAt: String(row.finished_at) } : {}),
      rowCount: Number(row.row_count),
      done: counts.done,
      failed: counts.failed ?? 0,
      metrics: parse<Record<string, number>>(row.metrics, {}),
      costUsd: Number(row.cost_usd ?? 0),
      ...(row.error_message ? { errorMessage: String(row.error_message) } : {}),
    };
  }

  runs(workflowId: string, limit = 50): EvaluationRunSummary[] {
    return (this.db.prepare("SELECT * FROM evaluation_runs WHERE workflow_id = ? ORDER BY created_at DESC LIMIT ?").all(workflowId, Math.min(200, Math.max(1, limit))) as Record<string, unknown>[]).map((row) => this.summary(row));
  }

  run(id: string): (EvaluationRunSummary & { results: EvaluationResult[] }) | undefined {
    const row = this.db.prepare("SELECT * FROM evaluation_runs WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const results = (this.db.prepare("SELECT * FROM evaluation_results WHERE run_id = ? ORDER BY row_index").all(id) as Record<string, unknown>[]).map((entry) => ({
      rowIndex: Number(entry.row_index),
      ...(entry.execution_id ? { executionId: String(entry.execution_id) } : {}),
      status: String(entry.status),
      metrics: parse<Record<string, number>>(entry.metrics, {}),
      ...(entry.output ? { output: String(entry.output) } : {}),
      ...(entry.error_message ? { errorMessage: String(entry.error_message) } : {}),
    }));
    return { ...this.summary(row), results };
  }

  createRun(workflow: WorkflowFile, rowCount: number): string {
    const id = newId();
    this.db.prepare("INSERT INTO evaluation_runs (id, workflow_id, workflow_version_id, status, created_at, row_count) VALUES (?, ?, ?, 'running', ?, ?)").run(id, workflow.id, workflow.versionId, new Date().toISOString(), rowCount);
    return id;
  }

  saveResult(runId: string, result: EvaluationResult): void {
    this.db.prepare(`INSERT OR REPLACE INTO evaluation_results (run_id, row_index, execution_id, status, metrics, output, error_message) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      runId, result.rowIndex, result.executionId ?? null, result.status, JSON.stringify(result.metrics), result.output ?? null, result.errorMessage ?? null,
    );
  }

  finishRun(runId: string, status: EvaluationRunSummary["status"], metrics: Record<string, number>, costUsd: number, errorMessage?: string): void {
    this.db.prepare("UPDATE evaluation_runs SET status = ?, finished_at = ?, metrics = ?, cost_usd = ?, error_message = ? WHERE id = ?").run(status, new Date().toISOString(), JSON.stringify(metrics), costUsd, errorMessage ?? null, runId);
  }

  deleteRun(runId: string): boolean {
    return Number(this.db.prepare("DELETE FROM evaluation_runs WHERE id = ?").run(runId).changes) > 0;
  }

  /** Runs still `running` after a restart were interrupted. */
  markInterrupted(): void {
    this.db.prepare("UPDATE evaluation_runs SET status = 'error', finished_at = ?, error_message = 'Interrupted by a restart' WHERE status = 'running'").run(new Date().toISOString());
  }
}

/** The metrics of the run's latest Set-metrics output (its first item). */
export function metricsOf(workflow: WorkflowFile, result: RunResult | undefined): Record<string, number> {
  let best: { at: number; metrics: Record<string, number> } | undefined;
  for (const node of workflow.nodes) {
    if (node.type !== EVALUATION_NODE_TYPE || (node.parameters.operation ?? "setMetrics") !== "setMetrics") continue;
    for (const run of result?.runData[node.name] ?? []) {
      const metrics = (run.data?.main?.[0]?.[0]?.json as { metrics?: Record<string, unknown> } | undefined)?.metrics;
      if (!metrics || (best && best.at > run.startTime)) continue;
      best = { at: run.startTime, metrics: Object.fromEntries(Object.entries(metrics).filter(([, value]) => typeof value === "number" && Number.isFinite(value))) as Record<string, number> };
    }
  }
  return best?.metrics ?? {};
}

/** The mean of each metric over the rows that report it, plus `success_rate`. */
export function averageMetrics(results: readonly EvaluationResult[]): Record<string, number> {
  const sums = new Map<string, { sum: number; count: number }>();
  for (const result of results) {
    if (result.status !== "success") continue;
    for (const [name, value] of Object.entries(result.metrics)) {
      const entry = sums.get(name) ?? { sum: 0, count: 0 };
      entry.sum += value;
      entry.count += 1;
      sums.set(name, entry);
    }
  }
  const averages: Record<string, number> = {};
  for (const [name, { sum, count }] of sums) averages[name] = Math.round((sum / count) * 1000) / 1000;
  averages.success_rate = results.length ? Math.round((results.filter((result) => result.status === "success").length / results.length) * 1000) / 1000 : 0;
  return averages;
}

export interface EvaluationHost {
  evaluations: EvaluationRepository;
  run(input: { workflow: WorkflowFile; mode: "evaluation"; triggerNode: string; triggerItems: { json: Record<string, unknown> }[] }): { executionId: string; done: Promise<{ status: string; costUsd: number; errorMessage?: string }>; result: Promise<RunResult | undefined> };
  stop(executionId: string): void;
}

const active = new Map<string, { workflowId: string; canceled: boolean; executionId?: string }>();

/** Starts an evaluation in the background; returns its run id at once. One per workflow at a time. */
export function startEvaluation(host: EvaluationHost, workflow: WorkflowFile): string {
  const trigger = workflow.nodes.find((node) => node.type === EVALUATION_TRIGGER_TYPE && !node.disabled);
  if (!trigger) throw new WorkflowError("invalid_request", "The workflow has no Evaluation Trigger");
  if ([...active.values()].some((state) => state.workflowId === workflow.id)) {
    throw new WorkflowError("invalid_request", "An evaluation of this workflow is already running");
  }
  const { rows } = host.evaluations.dataset(workflow.id);
  if (!rows.length) throw new WorkflowError("invalid_request", "The dataset has no rows");
  const runId = host.evaluations.createRun(workflow, rows.length);
  const state: { workflowId: string; canceled: boolean; executionId?: string } = { workflowId: workflow.id, canceled: false };
  active.set(runId, state);
  void (async () => {
    const results: EvaluationResult[] = [];
    let costUsd = 0;
    try {
      for (const [index, row] of rows.entries()) {
        if (state.canceled) break;
        let result: EvaluationResult;
        try {
          const started = host.run({ workflow: structuredClone(workflow), mode: "evaluation", triggerNode: trigger.name, triggerItems: [rowItem(row, index)] });
          state.executionId = started.executionId;
          const [summary, run] = await Promise.all([started.done, started.result]);
          costUsd += summary.costUsd ?? 0;
          const output = run?.lastNodeOutput?.[0]?.json;
          result = {
            rowIndex: index,
            executionId: started.executionId,
            status: summary.status,
            metrics: metricsOf(workflow, run),
            ...(output ? { output: JSON.stringify(output).slice(0, MAX_OUTPUT_CHARS) } : {}),
            ...(summary.errorMessage ? { errorMessage: summary.errorMessage } : {}),
          };
        } catch (error) {
          result = { rowIndex: index, status: "error", metrics: {}, errorMessage: error instanceof Error ? error.message : String(error) };
        }
        results.push(result);
        host.evaluations.saveResult(runId, result);
      }
      host.evaluations.finishRun(runId, state.canceled ? "canceled" : "success", averageMetrics(results), costUsd);
    } catch (error) {
      host.evaluations.finishRun(runId, "error", averageMetrics(results), costUsd, error instanceof Error ? error.message : String(error));
    } finally {
      active.delete(runId);
    }
  })();
  return runId;
}

export function cancelEvaluation(host: EvaluationHost, runId: string): boolean {
  const state = active.get(runId);
  if (!state) return false;
  state.canceled = true;
  if (state.executionId) host.stop(state.executionId);
  return true;
}

export function evaluationRunning(runId: string): boolean {
  return active.has(runId);
}
