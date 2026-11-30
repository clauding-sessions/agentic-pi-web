// [agentic-fork] Insights beyond pruning (plan §7): pruning folds the executions it deletes into a
// daily rollup per workflow and mode (and per model), so Insights keep their history while the
// executions themselves stay bounded. Recent data is read from `executions` (exact); a day only
// ever lives in one of the two. The time index keeps the range reads a range scan.

import type { DatabaseSync } from "node:sqlite";

export const version = 7;
export const name = "insights-rollup";

export function up(db: DatabaseSync): void {
  db.exec(`CREATE INDEX executions_by_time ON executions (created_at, mode, workflow_id);
CREATE TABLE insights_daily (
  day TEXT NOT NULL, workflow_id TEXT NOT NULL, mode TEXT NOT NULL, workflow_name TEXT NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0, success INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
  canceled INTEGER NOT NULL DEFAULT 0, runtime_sum REAL NOT NULL DEFAULT 0, runtime_count INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, workflow_id, mode)
);
CREATE TABLE insights_daily_models (
  day TEXT NOT NULL, workflow_id TEXT NOT NULL, mode TEXT NOT NULL, provider TEXT NOT NULL, model_id TEXT NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, workflow_id, mode, provider, model_id)
);`);
}
