// [agentic-fork] P6: executions get the mode `evaluation` (a CHECK constraint, so the table is
// rebuilt the documented SQLite way with foreign keys off), plus datasets and runs of evaluations.

import type { DatabaseSync } from "node:sqlite";

export const version = 5;
export const name = "extras";
/** The runner switches foreign keys off around this migration: dropping `executions` must not cascade. */
export const foreignKeysOff = true;

export function up(db: DatabaseSync): void {
  db.exec(`
CREATE TABLE executions_new (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL, workflow_version_id TEXT NOT NULL, workflow_name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('manual','trigger','webhook','retry','integrated','error','builder_test','evaluation')),
  status TEXT NOT NULL CHECK (status IN ('new','running','waiting','success','error','canceled','crashed')),
  trigger_node TEXT, created_at TEXT NOT NULL, started_at TEXT, stopped_at TEXT, wait_till TEXT,
  retry_of TEXT REFERENCES executions(id) ON DELETE SET NULL, retry_success_id TEXT,
  parent_execution_id TEXT,
  cost_usd REAL NOT NULL DEFAULT 0, tokens_input INTEGER NOT NULL DEFAULT 0,
  tokens_output INTEGER NOT NULL DEFAULT 0, tokens_cache_read INTEGER NOT NULL DEFAULT 0,
  error_message TEXT, error_node TEXT,
  custom_data TEXT,
  owner_pid INTEGER,
  heartbeat_at TEXT
);
`);
  const columns = (db.prepare("PRAGMA table_info(executions)").all() as { name: string }[]).map((column) => column.name);
  const shared = columns.filter((column) => column !== "id").map((column) => `"${column}"`);
  db.exec(`INSERT INTO executions_new ("id", ${shared.join(", ")}) SELECT "id", ${shared.join(", ")} FROM executions`);
  const indexes = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'executions' AND sql IS NOT NULL").all() as { sql: string }[]).map((row) => row.sql);
  db.exec("DROP TABLE executions");
  db.exec("ALTER TABLE executions_new RENAME TO executions");
  for (const sql of indexes) db.exec(sql);
  const broken = db.prepare("PRAGMA foreign_key_check").all();
  if (broken.length) throw new Error(`foreign key check failed after rebuilding executions: ${JSON.stringify(broken.slice(0, 3))}`);

  db.exec(`
CREATE TABLE evaluation_datasets (
  workflow_id TEXT PRIMARY KEY,
  rows TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE evaluation_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  workflow_version_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','success','error','canceled')),
  created_at TEXT NOT NULL,
  finished_at TEXT,
  row_count INTEGER NOT NULL,
  metrics TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  error_message TEXT
);
CREATE INDEX evaluation_runs_by_workflow ON evaluation_runs (workflow_id, created_at DESC);
CREATE TABLE evaluation_results (
  run_id TEXT NOT NULL REFERENCES evaluation_runs(id) ON DELETE CASCADE,
  row_index INTEGER NOT NULL,
  execution_id TEXT,
  status TEXT NOT NULL,
  metrics TEXT,
  output TEXT,
  error_message TEXT,
  PRIMARY KEY (run_id, row_index)
);
`);
}
