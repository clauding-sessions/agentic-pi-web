// [agentic-fork] P3a: a persistent agent session remembers the configuration it was started with,
// so a changed profile starts a new session (06 §6).

import type { DatabaseSync } from "node:sqlite";

export const version = 3;
export const name = "agent-sessions";

export function up(db: DatabaseSync): void {
  db.exec(`ALTER TABLE persistent_agent_sessions ADD COLUMN profile_hash TEXT`);
}
