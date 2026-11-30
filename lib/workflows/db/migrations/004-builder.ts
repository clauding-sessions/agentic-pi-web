// [agentic-fork] P3b: the builder session of each workflow (10-builder.md §1). Kept here rather than
// only in `meta.builderSessionId`, which would bump the workflow's version under the open editor.

import type { DatabaseSync } from "node:sqlite";

export const version = 4;
export const name = "builder";

export function up(db: DatabaseSync): void {
  db.exec(`CREATE TABLE builder_sessions (
    workflow_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    session_path TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
}
