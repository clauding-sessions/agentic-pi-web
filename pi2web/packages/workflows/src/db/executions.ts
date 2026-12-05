// Execution rows and their run data (01-data-model.md §4, 02-engine.md §11). Agent runs are
// agent-runs.ts, the audit log audit-log.ts.

import type { DatabaseSync } from "node:sqlite";
import { present } from "../errors.ts";
import type {
  CustomData,
  ExecutionMode,
  ExecutionStatus,
  ExecutionSummary,
  Item,
  RunData,
  Usage,
  WorkflowFile,
} from "../types.ts";
import { parseJson, transaction } from "./index.ts";
import { decodeCursor, encodeCursor, type ExecutionRow, processAlive, toSummary } from "./execution-rows.ts";

export interface ExecutionData {
  workflow: WorkflowFile;
  runData: RunData;
  stack?: unknown;
  waitingState?: unknown;
  triggerPayload?: Item[];
  resolvedProfiles?: Record<string, unknown>;
}

export interface ListExecutionsQuery {
  workflowId?: string;
  status?: ExecutionStatus[];
  mode?: ExecutionMode[];
  from?: string;
  to?: string;
  /** Custom data (`$execution.customData`): an exact value of one key (P6, 09 §2.2). */
  customData?: { key: string; value: string };
  limit?: number;
  cursor?: string;
}

export class ExecutionRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  create(input: {
    id: string;
    workflow: WorkflowFile;
    mode: ExecutionMode;
    triggerNode?: string;
    retryOf?: string;
    parentExecutionId?: string;
    triggerPayload?: Item[];
    customData?: CustomData;
    createdAt?: string;
  }): ExecutionSummary {
    const createdAt = input.createdAt ?? new Date().toISOString();
    transaction(this.db, () => {
      this.db.prepare(`INSERT INTO executions (id, workflow_id, workflow_version_id, workflow_name, mode, status, trigger_node,
          created_at, retry_of, parent_execution_id, custom_data)
        VALUES (?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?)`).run(
        input.id,
        input.workflow.id,
        input.workflow.versionId,
        input.workflow.name,
        input.mode,
        input.triggerNode ?? null,
        createdAt,
        input.retryOf ?? null,
        input.parentExecutionId ?? null,
        input.customData && Object.keys(input.customData).length ? JSON.stringify(input.customData) : null,
      );
      this.db.prepare(`INSERT INTO execution_data (execution_id, workflow_snapshot, run_data, trigger_payload) VALUES (?, ?, '{}', ?)`).run(
        input.id,
        JSON.stringify(input.workflow),
        input.triggerPayload ? JSON.stringify(input.triggerPayload) : null,
      );
    });
    return present(this.get(input.id), "The new execution");
  }

  markRunning(id: string, pid = process.pid): void {
    const now = new Date().toISOString();
    this.db.prepare(`UPDATE executions SET status = 'running', started_at = COALESCE(started_at, ?), owner_pid = ?, heartbeat_at = ? WHERE id = ?`)
      .run(now, pid, now, id);
  }

  saveProgress(id: string, runData: RunData, stack: unknown): void {
    this.db.prepare(`UPDATE execution_data SET run_data = ?, execution_stack = ? WHERE execution_id = ?`)
      .run(JSON.stringify(runData), JSON.stringify(stack), id);
  }

  setResolvedProfiles(id: string, profiles: Record<string, unknown>): void {
    this.db.prepare(`UPDATE execution_data SET resolved_profiles = ? WHERE execution_id = ?`).run(JSON.stringify(profiles), id);
  }

  finish(id: string, result: {
    status: ExecutionStatus;
    runData: RunData;
    costUsd: number;
    tokens: Usage;
    errorMessage?: string;
    errorNode?: string;
    customData?: CustomData;
    /** saveData* = "none": keep only the row (01 §4.1). */
    keepData: boolean;
  }): void {
    transaction(this.db, () => {
      this.db.prepare(`UPDATE executions SET status = ?, stopped_at = ?, cost_usd = ?, tokens_input = ?, tokens_output = ?,
          tokens_cache_read = ?, error_message = ?, error_node = ?, custom_data = ?, heartbeat_at = NULL WHERE id = ?`).run(
        result.status,
        new Date().toISOString(),
        result.costUsd,
        result.tokens.input,
        result.tokens.output,
        result.tokens.cacheRead,
        result.errorMessage ?? null,
        result.errorNode ?? null,
        result.customData && Object.keys(result.customData).length ? JSON.stringify(result.customData) : null,
        id,
      );
      if (result.keepData) {
        this.db.prepare(`UPDATE execution_data SET run_data = ?, execution_stack = NULL WHERE execution_id = ?`).run(JSON.stringify(result.runData), id);
      } else {
        this.db.prepare(`DELETE FROM execution_data WHERE execution_id = ?`).run(id);
      }
      this.db.prepare(`DELETE FROM execution_queue WHERE execution_id = ?`).run(id);
    });
  }

  /** running → waiting (02 §1): the state to resume from; the slot is free again. */
  setWaiting(id: string, state: {
    runData: RunData;
    stack: unknown;
    waitTill?: string;
    waitingState: unknown;
    costUsd: number;
    tokens: Usage;
    customData?: CustomData;
  }): void {
    transaction(this.db, () => {
      this.db.prepare(`UPDATE executions SET status = 'waiting', wait_till = ?, cost_usd = ?, tokens_input = ?, tokens_output = ?,
          tokens_cache_read = ?, custom_data = ?, owner_pid = NULL, heartbeat_at = NULL WHERE id = ?`).run(
        state.waitTill ?? null,
        state.costUsd,
        state.tokens.input,
        state.tokens.output,
        state.tokens.cacheRead,
        state.customData && Object.keys(state.customData).length ? JSON.stringify(state.customData) : null,
        id,
      );
      this.db.prepare(`UPDATE execution_data SET run_data = ?, execution_stack = ?, waiting_state = ? WHERE execution_id = ?`)
        .run(JSON.stringify(state.runData), JSON.stringify(state.stack), JSON.stringify(state.waitingState), id);
    });
  }

  /**
   * waiting → running, atomically: true for exactly one caller (two processes, the sweeper and
   * the resume webhook never resume the same wait twice).
   */
  claimWaiting(id: string, pid = process.pid): boolean {
    const now = new Date().toISOString();
    const result = this.db.prepare(`UPDATE executions SET status = 'running', wait_till = NULL, owner_pid = ?, heartbeat_at = ? WHERE id = ? AND status = 'waiting'`)
      .run(pid, now, id);
    if (Number(result.changes) !== 1) return false;
    this.db.prepare(`UPDATE execution_data SET waiting_state = NULL WHERE execution_id = ?`).run(id);
    return true;
  }

  /** Waiting executions whose time has come (the wait sweeper). */
  dueWaiting(nowIso = new Date().toISOString(), limit = 50): string[] {
    return (this.db.prepare(`SELECT id FROM executions WHERE status = 'waiting' AND wait_till IS NOT NULL AND wait_till <= ? ORDER BY wait_till LIMIT ?`)
      .all(nowIso, limit) as { id: string }[]).map((row) => row.id);
  }

  countWaiting(): number {
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM executions WHERE status = 'waiting'`).get() as { n: number }).n);
  }

  setRetrySuccess(originalId: string, retryId: string): void {
    this.db.prepare(`UPDATE executions SET retry_success_id = ? WHERE id = ?`).run(retryId, originalId);
  }

  get(id: string): ExecutionSummary | undefined {
    const row = this.db.prepare(`SELECT * FROM executions WHERE id = ?`).get(id) as ExecutionRow | undefined;
    return row ? toSummary(row) : undefined;
  }

  getData(id: string): ExecutionData | undefined {
    const row = this.db.prepare(`SELECT * FROM execution_data WHERE execution_id = ?`).get(id) as {
      workflow_snapshot: string; run_data: string; execution_stack: string | null; waiting_state: string | null;
      trigger_payload: string | null; resolved_profiles: string | null;
    } | undefined;
    if (!row) return undefined;
    return {
      workflow: JSON.parse(row.workflow_snapshot) as WorkflowFile,
      runData: parseJson<RunData>(row.run_data, {}),
      ...(row.execution_stack ? { stack: parseJson<unknown>(row.execution_stack, null) } : {}),
      ...(row.waiting_state ? { waitingState: parseJson<unknown>(row.waiting_state, null) } : {}),
      ...(row.trigger_payload ? { triggerPayload: parseJson<Item[]>(row.trigger_payload, []) } : {}),
      ...(row.resolved_profiles ? { resolvedProfiles: parseJson<Record<string, unknown>>(row.resolved_profiles, {}) } : {}),
    };
  }

  list(query: ListExecutionsQuery = {}): { items: ExecutionSummary[]; nextCursor: string | null } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.workflowId) {
      where.push("workflow_id = ?");
      params.push(query.workflowId);
    }
    if (query.status?.length) {
      where.push(`status IN (${query.status.map(() => "?").join(",")})`);
      params.push(...query.status);
    }
    if (query.mode?.length) {
      where.push(`mode IN (${query.mode.map(() => "?").join(",")})`);
      params.push(...query.mode);
    }
    if (query.from) {
      where.push("created_at >= ?");
      params.push(query.from);
    }
    if (query.to) {
      where.push("created_at <= ?");
      params.push(query.to);
    }
    if (query.customData) {
      // The key is a JSON path segment: quoted, so dots or quotes in it cannot reach other fields.
      where.push("json_extract(custom_data, ?) = ?");
      params.push(`$."${query.customData.key.replace(/["\\]/g, "")}"`, query.customData.value);
    }
    const cursor = decodeCursor(query.cursor);
    if (cursor) {
      where.push("(created_at < ? OR (created_at = ? AND id < ?))");
      params.push(cursor[0], cursor[0], cursor[1]);
    }
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const rows = this.db.prepare(`SELECT * FROM executions ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY created_at DESC, id DESC LIMIT ?`).all(...params, limit + 1) as unknown as ExecutionRow[];
    const page = rows.slice(0, limit);
    return {
      items: page.map(toSummary),
      nextCursor: rows.length > limit && page.length ? encodeCursor(page[page.length - 1] as ExecutionRow) : null,
    };
  }

  countByStatus(): Record<ExecutionStatus, number> {
    const counts = { new: 0, running: 0, waiting: 0, success: 0, error: 0, canceled: 0, crashed: 0 } as Record<ExecutionStatus, number>;
    for (const row of this.db.prepare(`SELECT status, COUNT(*) AS n FROM executions WHERE status IN ('new','running','waiting') GROUP BY status`).all() as { status: ExecutionStatus; n: number }[]) {
      counts[row.status] = row.n;
    }
    return counts;
  }

  /** Deletes executions that are not running or waiting; returns how many went. */
  delete(ids: readonly string[]): string[] {
    const deleted: string[] = [];
    transaction(this.db, () => {
      const remove = this.db.prepare(`DELETE FROM executions WHERE id = ? AND status NOT IN ('running','new','waiting')`);
      for (const id of ids) {
        if (Number(remove.run(id).changes) > 0) deleted.push(id);
      }
    });
    return deleted;
  }

  /**
   * Pruning (01 §5): finished executions older than `maxAgeDays`, then beyond the newest
   * `maxCount`, in batches of 500. Never running, queued or waiting ones. Returns the ids and the
   * agent sessions they referenced (for `pruneAgentSessions`).
   */
  prune(options: { maxAgeDays: number; maxCount: number; now?: number }): { ids: string[]; sessionIds: string[] } {
    const cutoff = new Date((options.now ?? Date.now()) - options.maxAgeDays * 86_400_000).toISOString();
    const finished = `status NOT IN ('running','new','waiting')`;
    const old = (this.db.prepare(`SELECT id FROM executions WHERE ${finished} AND created_at < ?`).all(cutoff) as { id: string }[]).map((row) => row.id);
    const overflow = (this.db.prepare(`SELECT id FROM executions WHERE ${finished} ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?`).all(options.maxCount) as { id: string }[]).map((row) => row.id);
    const ids = [...new Set([...old, ...overflow])];
    const sessionIds: string[] = [];
    for (let start = 0; start < ids.length; start += 500) {
      const batch = ids.slice(start, start + 500);
      const marks = batch.map(() => "?").join(",");
      sessionIds.push(...(this.db.prepare(`SELECT DISTINCT session_id FROM execution_agent_runs WHERE execution_id IN (${marks})`).all(...batch) as { session_id: string }[]).map((row) => row.session_id));
      transaction(this.db, () => {
        // Insights keep what pruning removes, folded per day (migration 7).
        this.db.prepare(`INSERT INTO insights_daily (day, workflow_id, mode, workflow_name, runs, success, failed, canceled, runtime_sum, runtime_count, cost_usd, tokens)
          SELECT substr(created_at, 1, 10), workflow_id, mode, MAX(workflow_name), COUNT(*),
            SUM(status = 'success'), SUM(status IN ('error', 'crashed')), SUM(status = 'canceled'),
            COALESCE(SUM(CASE WHEN started_at IS NOT NULL AND stopped_at IS NOT NULL THEN MAX(0, (julianday(stopped_at) - julianday(started_at)) * 86400000.0) END), 0),
            SUM(started_at IS NOT NULL AND stopped_at IS NOT NULL), SUM(cost_usd), SUM(tokens_input + tokens_output)
          FROM executions WHERE id IN (${marks}) AND ${finished} GROUP BY 1, 2, 3
          ON CONFLICT (day, workflow_id, mode) DO UPDATE SET workflow_name = excluded.workflow_name, runs = runs + excluded.runs,
            success = success + excluded.success, failed = failed + excluded.failed, canceled = canceled + excluded.canceled,
            runtime_sum = runtime_sum + excluded.runtime_sum, runtime_count = runtime_count + excluded.runtime_count,
            cost_usd = cost_usd + excluded.cost_usd, tokens = tokens + excluded.tokens`).run(...batch);
        this.db.prepare(`INSERT INTO insights_daily_models (day, workflow_id, mode, provider, model_id, runs, cost_usd, tokens)
          SELECT substr(e.created_at, 1, 10), e.workflow_id, e.mode, COALESCE(r.provider, ''), COALESCE(r.model_id, ''), COUNT(*), SUM(r.cost_usd), SUM(r.tokens_input + r.tokens_output)
          FROM execution_agent_runs r JOIN executions e ON e.id = r.execution_id WHERE e.id IN (${marks}) AND e.${finished} GROUP BY 1, 2, 3, 4, 5
          ON CONFLICT (day, workflow_id, mode, provider, model_id) DO UPDATE SET runs = runs + excluded.runs, cost_usd = cost_usd + excluded.cost_usd, tokens = tokens + excluded.tokens`).run(...batch);
        this.db.prepare(`DELETE FROM executions WHERE id IN (${marks}) AND ${finished}`).run(...batch);
      });
    }
    return { ids, sessionIds };
  }

  /** Executions queued (`new`) when the process ended: they start again after a restart (02 §8). */
  queued(): ExecutionSummary[] {
    return (this.db.prepare(`SELECT * FROM executions WHERE status = 'new' ORDER BY created_at`).all() as unknown as ExecutionRow[]).map(toSummary);
  }

  /** Crashed executions of this boot whose run can continue (autoResumeCrashed). */
  crashedWithStack(ids: readonly string[]): string[] {
    if (!ids.length) return [];
    return (this.db.prepare(`SELECT execution_id FROM execution_data WHERE execution_stack IS NOT NULL AND execution_id IN (${ids.map(() => "?").join(",")})`).all(...ids) as { execution_id: string }[]).map((row) => row.execution_id);
  }

  deleteForWorkflow(workflowId: string): number {
    return Number(this.db.prepare(`DELETE FROM executions WHERE workflow_id = ? AND status NOT IN ('running','new','waiting')`).run(workflowId).changes);
  }

  lastExecutions(): Map<string, { id: string; status: ExecutionStatus; startedAt: string }> {
    const rows = this.db.prepare(`SELECT e.workflow_id, e.id, e.status, COALESCE(e.started_at, e.created_at) AS started
      FROM executions e JOIN (SELECT workflow_id, MAX(created_at) AS latest FROM executions GROUP BY workflow_id) l
      ON e.workflow_id = l.workflow_id AND e.created_at = l.latest`).all() as { workflow_id: string; id: string; status: ExecutionStatus; started: string }[];
    return new Map(rows.map((row) => [row.workflow_id, { id: row.id, status: row.status, startedAt: row.started }]));
  }

  costSince(sinceIso: string): Map<string, number> {
    const rows = this.db.prepare(`SELECT workflow_id, SUM(cost_usd) AS cost FROM executions WHERE created_at >= ? GROUP BY workflow_id`).all(sinceIso) as { workflow_id: string; cost: number }[];
    return new Map(rows.map((row) => [row.workflow_id, row.cost ?? 0]));
  }

  heartbeat(ids: readonly string[]): void {
    if (ids.length === 0) return;
    this.db.prepare(`UPDATE executions SET heartbeat_at = ? WHERE id IN (${ids.map(() => "?").join(",")}) AND status = 'running'`)
      .run(new Date().toISOString(), ...ids);
  }

  /** Recovery at boot (02 §8): running rows of a dead owner become crashed. */
  markCrashed(options: { pid?: number; staleMs?: number; now?: number; isAlive?: (pid: number) => boolean } = {}): ExecutionSummary[] {
    const pid = options.pid ?? process.pid;
    const threshold = new Date((options.now ?? Date.now()) - (options.staleMs ?? 60_000)).toISOString();
    const isAlive = options.isAlive ?? processAlive;
    // A foreign owner that no longer exists crashed now; a live one only when its heartbeat stopped.
    const rows = (this.db.prepare(`SELECT * FROM executions WHERE status = 'running' AND (owner_pid IS NULL OR owner_pid != ?)`).all(pid) as unknown as ExecutionRow[])
      .filter((row) => row.owner_pid === null || !isAlive(row.owner_pid) || row.heartbeat_at === null || row.heartbeat_at < threshold);
    const update = this.db.prepare(`UPDATE executions SET status = 'crashed', stopped_at = ?, error_message = ? WHERE id = ?`);
    const now = new Date().toISOString();
    for (const row of rows) update.run(now, "Pi2Web stopped while the execution was running", row.id);
    return rows.map((row) => toSummary({ ...row, status: "crashed" }));
  }
}
