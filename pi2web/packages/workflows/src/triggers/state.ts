// trigger_state and the 24-hour dedupe window (01 §4, 07 §1.3).

import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "../db/index.ts";
import type { TriggerState } from "../trigger-node-types.ts";

const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;

export class TriggerStateRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get(workflowId: string, nodeId: string): TriggerState {
    const row = this.db.prepare(`SELECT last_fired_at, next_due_at, cursor, last_error FROM trigger_state WHERE workflow_id = ? AND node_id = ?`)
      .get(workflowId, nodeId) as Record<string, string | null> | undefined;
    if (!row) return {};
    return {
      ...(row.last_fired_at ? { lastFiredAt: row.last_fired_at } : {}),
      ...(row.next_due_at ? { nextDueAt: row.next_due_at } : {}),
      ...(row.cursor ? { cursor: parseJson<unknown>(row.cursor, undefined) } : {}),
      ...(row.last_error ? { lastError: row.last_error } : {}),
    };
  }

  set(workflowId: string, nodeId: string, patch: Partial<TriggerState>): TriggerState {
    const next = { ...this.get(workflowId, nodeId), ...patch };
    this.db.prepare(`INSERT INTO trigger_state (workflow_id, node_id, last_fired_at, next_due_at, cursor, last_error) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (workflow_id, node_id) DO UPDATE SET last_fired_at = excluded.last_fired_at, next_due_at = excluded.next_due_at,
        cursor = excluded.cursor, last_error = excluded.last_error`).run(
      workflowId, nodeId, next.lastFiredAt ?? null, next.nextDueAt ?? null,
      next.cursor === undefined ? null : JSON.stringify(next.cursor), next.lastError ?? null,
    );
    return next;
  }

  /** Nearest due times of all triggers (Debug panel, health). */
  nextDue(limit = 20): { workflowId: string; nodeId: string; nextDueAt: string }[] {
    return (this.db.prepare(`SELECT workflow_id, node_id, next_due_at FROM trigger_state WHERE next_due_at IS NOT NULL ORDER BY next_due_at LIMIT ?`).all(limit) as unknown as { workflow_id: string; node_id: string; next_due_at: string }[])
      .map((row) => ({ workflowId: row.workflow_id, nodeId: row.node_id, nextDueAt: row.next_due_at }));
  }

  removeWorkflow(workflowId: string): void {
    this.db.prepare(`DELETE FROM trigger_state WHERE workflow_id = ?`).run(workflowId);
    this.db.prepare(`DELETE FROM trigger_dedupe WHERE workflow_id = ?`).run(workflowId);
  }

  /** The execution an earlier emit with this key started within 24 h, if any. */
  dedupe(workflowId: string, key: string, now = Date.now()): string | undefined {
    const cutoff = new Date(now - DEDUPE_WINDOW_MS).toISOString();
    this.db.prepare(`DELETE FROM trigger_dedupe WHERE created_at < ?`).run(cutoff);
    const row = this.db.prepare(`SELECT execution_id FROM trigger_dedupe WHERE workflow_id = ? AND dedupe_key = ?`).get(workflowId, key) as { execution_id: string } | undefined;
    return row?.execution_id;
  }

  rememberDedupe(workflowId: string, key: string, executionId: string, now = Date.now()): void {
    this.db.prepare(`INSERT OR REPLACE INTO trigger_dedupe (workflow_id, dedupe_key, execution_id, created_at) VALUES (?, ?, ?, ?)`)
      .run(workflowId, key.slice(0, 512), executionId, new Date(now).toISOString());
  }
}
