// The audit log (12 §8): who used a credential, rotated the key, resumed or pruned what.
// Entries are kept 90 days.

import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "./index.ts";

/** One entry as the audit view shows it. */
export interface AuditEntry {
  id: number;
  at: string;
  action: string;
  workflowId?: string;
  executionId?: string;
  credentialId?: string;
  details?: unknown;
}

export class AuditLog {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Records one action; `data` is stored as JSON. */
  record(action: string, details: { workflowId?: string; executionId?: string; credentialId?: string; data?: unknown } = {}): void {
    this.db.prepare(`INSERT INTO audit_log (at, action, workflow_id, execution_id, credential_id, details) VALUES (?, ?, ?, ?, ?, ?)`).run(
      new Date().toISOString(), action, details.workflowId ?? null, details.executionId ?? null, details.credentialId ?? null,
      details.data === undefined ? null : JSON.stringify(details.data),
    );
  }

  /** Entries, newest first; `before` pages by id. */
  entries(query: { action?: string; workflowId?: string; before?: number; limit?: number } = {}): AuditEntry[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.action) {
      where.push("action = ?");
      params.push(query.action);
    }
    if (query.workflowId) {
      where.push("workflow_id = ?");
      params.push(query.workflowId);
    }
    if (query.before) {
      where.push("id < ?");
      params.push(query.before);
    }
    const limit = Math.min(Math.max(query.limit ?? 100, 1), 500);
    const rows = this.db.prepare(`SELECT * FROM audit_log ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`).all(...params, limit) as { id: number; at: string; action: string; workflow_id: string | null; execution_id: string | null; credential_id: string | null; details: string | null }[];
    return rows.map((row) => ({
      id: row.id,
      at: row.at,
      action: row.action,
      ...(row.workflow_id ? { workflowId: row.workflow_id } : {}),
      ...(row.execution_id ? { executionId: row.execution_id } : {}),
      ...(row.credential_id ? { credentialId: row.credential_id } : {}),
      ...(row.details ? { details: parseJson<unknown>(row.details, null) } : {}),
    }));
  }

  /** Deletes entries older than `maxAgeDays`; answers how many. */
  prune(maxAgeDays = 90, now = Date.now()): number {
    return Number(this.db.prepare(`DELETE FROM audit_log WHERE at < ?`).run(new Date(now - maxAgeDays * 86_400_000).toISOString()).changes);
  }
}
