"use strict";

// [agentic-fork] `pi-web workflows backup <target>` and `pi-web workflows rotate-key` (12 §3, §8.5).
// Plain Node (the CLI has no TypeScript runtime): node:sqlite for the database, the same AES-256-GCM
// record format as lib/workflows/credentials/store.ts (iv | tag | ciphertext, AAD "id|type").

// eslint-disable-next-line @typescript-eslint/no-require-imports
const crypto = require("crypto");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const os = require("os");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

function agentDir(env = process.env) {
  const configured = env.PI_CODING_AGENT_DIR && env.PI_CODING_AGENT_DIR.trim();
  if (configured) return configured.replace(/^~(?=$|[\\/])/, os.homedir());
  return path.join(os.homedir(), ".pi", "agent");
}

function openDb(file) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

function parseKey(text) {
  const value = String(text || "").trim();
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, "hex");
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    const decoded = Buffer.from(value, "base64");
    if (decoded.length === 32) return decoded;
  }
  return null;
}

function keyId(key) {
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 8);
}

function encrypt(key, id, type, data) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${id}|${type}`, "utf8"));
  const body = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function decrypt(key, id, type, blob) {
  const buffer = Buffer.from(blob);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, buffer.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${id}|${type}`, "utf8"));
  decipher.setAuthTag(buffer.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString("utf8"));
}

/** VACUUM INTO for the database, copies of workflows/ and (optionally) workflow-data/, a manifest. */
function backup(target, { dir = agentDir(), binary = true, log = console.log } = {}) {
  if (!target) throw new Error("Name the backup folder: pi-web workflows backup <folder>");
  const destination = path.resolve(target);
  if (fs.existsSync(destination) && fs.readdirSync(destination).length) throw new Error(`${destination} is not empty`);
  fs.mkdirSync(destination, { recursive: true });
  const dbFile = path.join(dir, "workflows.db");
  if (!fs.existsSync(dbFile)) throw new Error(`No workflow database in ${dir}`);
  const db = openDb(dbFile);
  let migrations = [];
  try {
    db.prepare("VACUUM INTO ?").run(path.join(destination, "workflows.db"));
    migrations = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map((row) => row.version);
  } finally {
    db.close();
  }
  const copied = [];
  for (const folder of ["workflows", ...(binary ? ["workflow-data"] : [])]) {
    const source = path.join(dir, folder);
    if (!fs.existsSync(source)) continue;
    fs.cpSync(source, path.join(destination, folder), { recursive: true });
    copied.push(folder);
  }
  const manifest = { createdAt: new Date().toISOString(), agentDir: dir, migrations, folders: copied, keyIncluded: false };
  fs.writeFileSync(path.join(destination, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  log(`Backup written to ${destination}`);
  log("The credential key (workflows.key or PI_WEB_ENCRYPTION_KEY) is not in the backup: keep it separately, or credentials cannot be read after a restore.");
  return manifest;
}

/** Re-encrypts every credential with a new key in one transaction (12 §3). */
function rotateKey({ dir = agentDir(), env = process.env, newKey, log = console.log } = {}) {
  const keyFile = path.join(dir, "workflows.key");
  const fromEnv = env.PI_WEB_ENCRYPTION_KEY && env.PI_WEB_ENCRYPTION_KEY.trim();
  const current = fromEnv ? parseKey(fromEnv) : fs.existsSync(keyFile) ? parseKey(fs.readFileSync(keyFile, "utf8")) : null;
  if (!current) throw new Error("No current credential key (PI_WEB_ENCRYPTION_KEY or workflows.key)");
  const next = newKey ? parseKey(newKey) : crypto.randomBytes(32);
  if (!next) throw new Error("--new-key must be 32 bytes as Base64 or hex");
  const db = openDb(path.join(dir, "workflows.db"));
  let count = 0;
  try {
    const rows = db.prepare("SELECT id, type, data_encrypted FROM credentials").all();
    const plain = rows.map((row) => ({ id: row.id, type: row.type, data: decrypt(current, row.id, row.type, row.data_encrypted) }));
    db.exec("BEGIN IMMEDIATE");
    try {
      const update = db.prepare("UPDATE credentials SET data_encrypted = ?, key_id = ? WHERE id = ?");
      for (const record of plain) update.run(encrypt(next, record.id, record.type, record.data), keyId(next), record.id);
      db.prepare("INSERT INTO audit_log (at, action, details) VALUES (?, 'key_rotated', ?)").run(new Date().toISOString(), JSON.stringify({ credentials: plain.length, keyId: keyId(next) }));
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
    log(`Re-encrypted ${count} credentials. Set PI_WEB_ENCRYPTION_KEY to the new key before the next start:`);
    log(next.toString("base64"));
  } else {
    fs.writeFileSync(`${keyFile}.tmp`, `${next.toString("base64")}\n`, { mode: 0o600 });
    fs.renameSync(`${keyFile}.tmp`, keyFile);
    log(`Re-encrypted ${count} credentials; ${keyFile} holds the new key (id ${keyId(next)}).`);
  }
  log("Restart Pi Web if it is running: it keeps the old key in memory.");
  return { count, keyId: keyId(next) };
}

function runWorkflowsCommand(positionals, values, { log = console.log, error = console.error, env = process.env } = {}) {
  const [action, target] = positionals;
  try {
    if (action === "backup") {
      backup(target, { dir: values["agent-dir"] || agentDir(env), binary: values["no-binary"] !== true, log });
      return 0;
    }
    if (action === "rotate-key") {
      rotateKey({ dir: values["agent-dir"] || agentDir(env), env, newKey: values["new-key"], log });
      return 0;
    }
    error("Usage: pi-web workflows backup <folder> [--no-binary] | pi-web workflows rotate-key [--new-key <key>]");
    return 1;
  } catch (failure) {
    error(failure instanceof Error ? failure.message : String(failure));
    return 1;
  }
}

module.exports = { backup, rotateKey, runWorkflowsCommand, agentDir };
