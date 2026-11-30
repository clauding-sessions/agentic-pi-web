// [agentic-fork] Project workflows (01-data-model.md §1): the project folders whose
// `.pi/workflows/` the index reads. A folder is added when a workflow is created there or by hand.

import type { DatabaseSync } from "node:sqlite";

export const version = 6;
export const name = "projects";

export function up(db: DatabaseSync): void {
  db.exec(`CREATE TABLE workflow_projects (
    cwd TEXT PRIMARY KEY,
    added_at TEXT NOT NULL
  )`);
}
