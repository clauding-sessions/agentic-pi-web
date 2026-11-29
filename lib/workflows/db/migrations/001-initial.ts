// [agentic-fork] Initial schema (01-data-model.md §4).

import type { DatabaseSync } from "node:sqlite";

export const version = 1;
export const name = "initial";

export function up(db: DatabaseSync): void {
  db.exec(`
CREATE TABLE workflow_index (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL,
  tags TEXT NOT NULL,
  trigger_types TEXT NOT NULL,
  file_path TEXT NOT NULL, scope TEXT NOT NULL CHECK (scope IN ('global','project')),
  project_cwd TEXT, version_id TEXT NOT NULL, updated_at TEXT NOT NULL,
  file_mtime_ms INTEGER NOT NULL, file_size INTEGER NOT NULL,
  issues TEXT
);

CREATE TABLE workflow_versions (
  workflow_id TEXT NOT NULL, version_id TEXT NOT NULL, created_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('editor','autosave','builder','import','restore','external')),
  snapshot TEXT NOT NULL,
  PRIMARY KEY (workflow_id, version_id)
);
CREATE INDEX workflow_versions_by_time ON workflow_versions (workflow_id, created_at DESC);

CREATE TABLE executions (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL, workflow_version_id TEXT NOT NULL, workflow_name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('manual','trigger','webhook','retry','integrated','error','builder_test')),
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
CREATE INDEX executions_by_workflow ON executions (workflow_id, created_at DESC);
CREATE INDEX executions_by_status ON executions (status, created_at);
CREATE INDEX executions_waiting ON executions (wait_till) WHERE status = 'waiting';

CREATE TABLE execution_data (
  execution_id TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE,
  workflow_snapshot TEXT NOT NULL,
  resolved_profiles TEXT,
  run_data TEXT NOT NULL,
  execution_stack TEXT,
  waiting_state TEXT,
  trigger_payload TEXT
);

CREATE TABLE execution_agent_runs (
  execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
  node_name TEXT NOT NULL, run_index INTEGER NOT NULL, item_index INTEGER NOT NULL,
  session_id TEXT NOT NULL, session_path TEXT, agent_profile TEXT,
  provider TEXT, model_id TEXT, status TEXT NOT NULL,
  cost_usd REAL NOT NULL DEFAULT 0, tokens_input INTEGER NOT NULL DEFAULT 0,
  tokens_output INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, stopped_at TEXT,
  PRIMARY KEY (execution_id, node_name, run_index, item_index)
);
CREATE INDEX agent_runs_by_session ON execution_agent_runs (session_id);

CREATE TABLE execution_queue (
  execution_id TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE,
  workflow_id TEXT NOT NULL, enqueued_at TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE trigger_state (
  workflow_id TEXT NOT NULL, node_id TEXT NOT NULL,
  last_fired_at TEXT, next_due_at TEXT, cursor TEXT,
  last_error TEXT, PRIMARY KEY (workflow_id, node_id)
);

CREATE TABLE webhooks (
  method TEXT NOT NULL, path TEXT NOT NULL,
  workflow_id TEXT NOT NULL, node_id TEXT NOT NULL,
  is_dynamic INTEGER NOT NULL,
  path_segments INTEGER NOT NULL,
  PRIMARY KEY (method, path)
);

CREATE TABLE credentials (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, type TEXT NOT NULL,
  data_encrypted BLOB NOT NULL,
  key_id TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE variables (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE persistent_agent_sessions (
  workflow_id TEXT NOT NULL, node_id TEXT NOT NULL, memory_key TEXT NOT NULL,
  session_id TEXT NOT NULL, session_path TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (workflow_id, node_id, memory_key)
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, action TEXT NOT NULL,
  workflow_id TEXT, execution_id TEXT, credential_id TEXT, details TEXT
);
`);
}
