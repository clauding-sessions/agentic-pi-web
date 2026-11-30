// [agentic-fork] Backup (12 §8.5) for POST /api/workflows/backup: VACUUM INTO for the database, copies
// of workflows/ and workflow-data/, a manifest. `pi-web workflows backup` (bin/pi-web-workflows.js)
// does the same in plain Node; keep both in step. The key is never included.

import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import type { DatabaseSync } from "node:sqlite";

export interface BackupManifest {
  createdAt: string;
  agentDir: string;
  migrations: number[];
  folders: string[];
  keyIncluded: false;
}

export function backupWorkflows(db: DatabaseSync, agentDir: string, target: string, options: { binary?: boolean } = {}): BackupManifest {
  const destination = resolve(target);
  if (existsSync(destination) && readdirSync(destination).length) throw new Error(`${destination} is not empty`);
  mkdirSync(destination, { recursive: true });
  db.prepare("VACUUM INTO ?").run(join(destination, "workflows.db"));
  const migrations = (db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as { version: number }[]).map((row) => row.version);
  const folders: string[] = [];
  for (const folder of ["workflows", ...(options.binary === false ? [] : ["workflow-data"])]) {
    const source = join(agentDir, folder);
    if (!existsSync(source)) continue;
    cpSync(source, join(destination, folder), { recursive: true });
    folders.push(folder);
  }
  const manifest: BackupManifest = { createdAt: new Date().toISOString(), agentDir, migrations, folders, keyIncluded: false };
  writeFileSync(join(destination, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}
