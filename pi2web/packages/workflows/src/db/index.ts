// The workflow database (01-data-model.md §4–§5): node:sqlite, WAL, prepared
// statements, no ORM. Every access to workflows.db goes through this module.

import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname } from "node:path";
import * as m001 from "./migrations/001-initial.ts";
import * as m002 from "./migrations/002-triggers.ts";
import * as m003 from "./migrations/003-agent-sessions.ts";
import * as m004 from "./migrations/004-builder.ts";
import * as m005 from "./migrations/005-extras.ts";
import * as m006 from "./migrations/006-projects.ts";
import * as m007 from "./migrations/007-insights-index.ts";

export interface Migration {
  version: number;
  name: string;
  /** Run with foreign keys off (a table rebuild); they are switched on again and checked after. */
  foreignKeysOff?: boolean;
  up(db: DatabaseSync): void;
}

export const MIGRATIONS: readonly Migration[] = [m001, m002, m003, m004, m005, m006, m007];

export class MigrationError extends Error {
  readonly version: number;

  constructor(version: number, cause: unknown) {
    super(`Workflow database migration ${version} failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.version = version;
    this.name = "MigrationError";
  }
}

export function migrate(db: DatabaseSync, migrations: readonly Migration[] = MIGRATIONS): number[] {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const applied = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((row) => row.version),
  );
  const ran: number[] = [];
  for (const migration of [...migrations].sort((left, right) => left.version - right.version)) {
    if (applied.has(migration.version)) continue;
    // PRAGMA foreign_keys has no effect inside a transaction, so it is switched outside it.
    const keysWereOn = migration.foreignKeysOff ? (db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys === 1 : false;
    if (migration.foreignKeysOff) db.exec("PRAGMA foreign_keys = OFF");
    db.exec("BEGIN IMMEDIATE");
    try {
      migration.up(db);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(migration.version, new Date().toISOString());
      db.exec("COMMIT");
      ran.push(migration.version);
    } catch (error) {
      db.exec("ROLLBACK");
      throw new MigrationError(migration.version, error);
    } finally {
      if (keysWereOn) db.exec("PRAGMA foreign_keys = ON");
    }
  }
  return ran;
}

export function openWorkflowDb(path: string, options: { migrations?: readonly Migration[] } = {}): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // auto_vacuum must be chosen before the first table exists (pruning runs incremental_vacuum).
  db.exec("PRAGMA auto_vacuum = INCREMENTAL");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA synchronous = NORMAL");
  migrate(db, options.migrations);
  return db;
}

/** Runs `fn` in one write transaction. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== "string" || !text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
