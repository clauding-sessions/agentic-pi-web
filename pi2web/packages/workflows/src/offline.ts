// Offline maintenance while the server is stopped (12 §3, §8.5): a backup of the data folder
// and a credential key rotation. The server's command line calls these; the data folder is
// always named by the caller.

import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { writePrivateFileAtomicSync } from "./atomic-file.ts";
import { decryptCredential, encryptCredential, keyIdOf, parseKey, workflowsKeyPath } from "./credentials/store.ts";

type Log = (line: string) => void;

export interface OfflineBackupManifest {
  createdAt: string;
  agentDir: string;
  migrations: number[];
  folders: string[];
  keyIncluded: false;
}

function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

/** VACUUM INTO for the database, copies of workflows/ and (optionally) workflow-data/, a manifest. */
export function offlineBackup(target: string, options: { dir: string; binary?: boolean; log?: Log }): OfflineBackupManifest {
  const { dir, binary = true, log = () => {} } = options;
  if (!target) throw new Error("Name the backup folder");
  const destination = resolve(target);
  if (existsSync(destination) && readdirSync(destination).length) throw new Error(`${destination} is not empty`);
  const dbFile = join(dir, "workflows.db");
  if (!existsSync(dbFile)) throw new Error(`No workflow database in ${dir}`);
  mkdirSync(destination, { recursive: true });
  const db = openDb(dbFile);
  let migrations: number[];
  try {
    db.prepare("VACUUM INTO ?").run(join(destination, "workflows.db"));
    migrations = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map((row) => Number(row.version));
  } finally {
    db.close();
  }
  const folders: string[] = [];
  for (const folder of ["workflows", ...(binary ? ["workflow-data"] : [])]) {
    const source = join(dir, folder);
    if (!existsSync(source)) continue;
    cpSync(source, join(destination, folder), { recursive: true });
    folders.push(folder);
  }
  const manifest: OfflineBackupManifest = { createdAt: new Date().toISOString(), agentDir: dir, migrations, folders, keyIncluded: false };
  writeFileSync(join(destination, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  log(`Backup written to ${destination}`);
  log("The credential key (workflows.key or P2W_ENCRYPTION_KEY) is not in the backup: keep it separately, or credentials cannot be read after a restore.");
  return manifest;
}

/** Re-encrypts every credential with a new key in one transaction (12 §3). */
export function rotateCredentialKey(options: { dir: string; env?: Readonly<Record<string, string | undefined>>; newKey?: string; log?: Log }): { count: number; keyId: string } {
  const { dir, env = process.env, newKey, log = () => {} } = options;
  const keyFile = workflowsKeyPath(dir);
  const fromEnv = env.P2W_ENCRYPTION_KEY?.trim();
  const current = fromEnv ? parseKey(fromEnv) : existsSync(keyFile) ? parseKey(readFileSync(keyFile, "utf8")) : null;
  if (!current) throw new Error("No current credential key (P2W_ENCRYPTION_KEY or workflows.key)");
  const next = newKey === undefined ? randomBytes(32) : parseKey(newKey);
  if (!next) throw new Error("The new key must be 32 bytes as Base64 or hex");
  const nextId = keyIdOf(next);
  const db = openDb(join(dir, "workflows.db"));
  let count: number;
  try {
    const rows = db.prepare("SELECT id, type, data_encrypted FROM credentials").all();
    const plain = rows.map((row) => {
      const id = String(row.id);
      const type = String(row.type);
      return { id, type, data: decryptCredential(current, id, type, row.data_encrypted as Uint8Array) };
    });
    db.exec("BEGIN IMMEDIATE");
    try {
      const update = db.prepare("UPDATE credentials SET data_encrypted = ?, key_id = ? WHERE id = ?");
      for (const record of plain) update.run(encryptCredential(next, record.id, record.type, record.data), nextId, record.id);
      db.prepare("INSERT INTO audit_log (at, action, details) VALUES (?, 'key_rotated', ?)").run(new Date().toISOString(), JSON.stringify({ credentials: plain.length, keyId: nextId }));
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    count = plain.length;
  } finally {
    db.close();
  }
  if (fromEnv) {
    log(`Re-encrypted ${count} credentials. Set P2W_ENCRYPTION_KEY to the new key before the next start:`);
    log(next.toString("base64"));
  } else {
    writePrivateFileAtomicSync(keyFile, `${next.toString("base64")}\n`);
    log(`Re-encrypted ${count} credentials; ${keyFile} holds the new key (id ${nextId}).`);
  }
  return { count, keyId: nextId };
}
