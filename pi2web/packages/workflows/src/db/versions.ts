// Workflow versions (01 §1, §5): a snapshot per save, autosaves thinned to one every five
// minutes, pruned to the newest of each workflow.

import type { DatabaseSync } from "node:sqlite";
import type { WorkflowFile } from "../types.ts";
import { parseJson } from "./index.ts";

/** What made a version. */
export type VersionSource = "editor" | "autosave" | "builder" | "import" | "restore" | "external";

const AUTOSAVE_VERSION_INTERVAL_MS = 5 * 60 * 1000;

export class WorkflowVersions {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Saves the workflow's state; an autosave at most every five minutes. */
  add(workflow: WorkflowFile, source: VersionSource): void {
    if (source === "autosave") {
      const last = this.db.prepare(`SELECT created_at FROM workflow_versions WHERE workflow_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(workflow.id) as { created_at: string } | undefined;
      if (last && Date.now() - Date.parse(last.created_at) < AUTOSAVE_VERSION_INTERVAL_MS) return;
    }
    this.db.prepare(`INSERT OR REPLACE INTO workflow_versions (workflow_id, version_id, created_at, source, snapshot) VALUES (?, ?, ?, ?, ?)`)
      .run(workflow.id, workflow.versionId, new Date().toISOString(), source, JSON.stringify(workflow));
  }

  /** `versionsMaxPerWorkflow` (01 §5): keeps the newest versions of every workflow. */
  prune(maxPerWorkflow: number): number {
    return Number(this.db.prepare(`DELETE FROM workflow_versions WHERE rowid IN (
      SELECT rowid FROM (SELECT rowid, ROW_NUMBER() OVER (PARTITION BY workflow_id ORDER BY created_at DESC, rowid DESC) AS n FROM workflow_versions) WHERE n > ?)`).run(maxPerWorkflow).changes);
  }

  /** The newest versions of a workflow, without their snapshots. */
  list(id: string, limit = 50): { versionId: string; createdAt: string; source: VersionSource; nodeCount: number }[] {
    const rows = this.db.prepare(`SELECT version_id, created_at, source, snapshot FROM workflow_versions WHERE workflow_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(id, Math.min(Math.max(limit, 1), 200)) as { version_id: string; created_at: string; source: VersionSource; snapshot: string }[];
    return rows.map((row) => ({
      versionId: row.version_id,
      createdAt: row.created_at,
      source: row.source,
      nodeCount: parseJson<WorkflowFile | null>(row.snapshot, null)?.nodes.length ?? 0,
    }));
  }

  /** One version's snapshot. */
  get(id: string, versionId: string): WorkflowFile | undefined {
    const row = this.db.prepare(`SELECT snapshot FROM workflow_versions WHERE workflow_id = ? AND version_id = ?`).get(id, versionId) as { snapshot: string } | undefined;
    return row ? parseJson<WorkflowFile | undefined>(row.snapshot, undefined) : undefined;
  }
}
