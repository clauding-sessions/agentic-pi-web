// [agentic-fork] P2: idempotency keys of trigger emits (07-triggers.md §1.3: a dedupeKey used in
// the last 24 h starts no new execution).

import type { DatabaseSync } from "node:sqlite";

export const version = 2;
export const name = "triggers";

export function up(db: DatabaseSync): void {
  db.exec(`
CREATE TABLE trigger_dedupe (
  workflow_id TEXT NOT NULL, dedupe_key TEXT NOT NULL, execution_id TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (workflow_id, dedupe_key)
);
CREATE INDEX trigger_dedupe_by_time ON trigger_dedupe (created_at);
`);
}
