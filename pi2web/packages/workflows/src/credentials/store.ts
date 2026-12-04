// Encrypted credentials (12-security-ops.md §3): AES-256-GCM per record with a random
// 12-byte IV, stored as iv | tag | ciphertext, AAD = "id|type" so a moved record never decrypts.
// The key comes from P2W_ENCRYPTION_KEY or <data folder>/workflows.key (0600); a key file is
// only ever created while no encrypted record exists.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { writePrivateFileAtomicSync } from "../atomic-file.ts";
import { present, WorkflowError } from "../errors.ts";
import { newId } from "../ids.ts";
import { credentialType, SECRET_PLACEHOLDER, type CredentialTypeDescription } from "./types.ts";

export interface CredentialKey {
  key: Buffer;
  keyId: string;
  source: "env" | "file";
}

export interface CredentialSummary {
  id: string;
  name: string;
  type: string;
  createdAt: string;
  updatedAt: string;
}

export type CredentialKeyStatus = "ok" | "missing" | "mismatch" | "invalid_env";

export function workflowsKeyPath(agentDir: string): string {
  return join(agentDir, "workflows.key");
}

/** 32 bytes as Base64 or hex; anything else is refused. */
export function parseKey(text: string): Buffer | null {
  const value = text.trim();
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, "hex");
  try {
    const decoded = Buffer.from(value, "base64");
    if (decoded.length === 32 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) return decoded;
  } catch {
    // not base64
  }
  return null;
}

export function keyIdOf(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 8);
}

export function encryptCredential(key: Buffer, id: string, type: string, data: Record<string, unknown>): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${id}|${type}`, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

export function decryptCredential(key: Buffer, id: string, type: string, blob: Uint8Array): Record<string, unknown> {
  const buffer = Buffer.from(blob);
  const decipher = createDecipheriv("aes-256-gcm", key, buffer.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${id}|${type}`, "utf8"));
  decipher.setAuthTag(buffer.subarray(12, 28));
  const plain = Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString("utf8");
  const parsed: unknown = JSON.parse(plain);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function cleanData(type: CredentialTypeDescription, data: Record<string, unknown>): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};
  for (const property of type.properties) {
    const value = data[property.name];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") result[property.name] = value;
    else if (property.default !== null && property.default !== undefined && typeof property.default !== "object") {
      result[property.name] = property.default as string | number | boolean;
    }
  }
  for (const field of type.internalFields ?? []) {
    if (typeof data[field] === "string") result[field] = data[field] as string;
  }
  return result;
}

interface CredentialRow {
  id: string;
  name: string;
  type: string;
  created_at: string;
  updated_at: string;
}

function toSummary(row: CredentialRow): CredentialSummary {
  return { id: row.id, name: row.name, type: row.type, createdAt: row.created_at, updatedAt: row.updated_at };
}

export interface CredentialRepositoryOptions {
  agentDir: string;
  environment?: NodeJS.ProcessEnv;
  /** Built-in and plugin types (the service's registry); default: the built-ins. */
  resolveType?: (name: string) => CredentialTypeDescription | undefined;
}

export class CredentialRepository {
  private cachedKey: CredentialKey | null | undefined;

  private readonly db: DatabaseSync;
  private readonly options: CredentialRepositoryOptions;

  constructor(db: DatabaseSync, options: CredentialRepositoryOptions) {
    this.db = db;
    this.options = options;
  }

  private typeOf(name: string): CredentialTypeDescription | undefined {
    return this.options.resolveType ? this.options.resolveType(name) : credentialType(name);
  }

  private environment(): NodeJS.ProcessEnv {
    return this.options.environment ?? process.env;
  }

  private count(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM credentials`).get() as { n: number }).n;
  }

  /** The key, if there is one; `create` makes a key file when no record needs an older key. */
  private loadKey(create: boolean): CredentialKey | null {
    if (this.cachedKey) return this.cachedKey;
    const fromEnv = this.environment().P2W_ENCRYPTION_KEY;
    if (fromEnv) {
      const key = parseKey(fromEnv);
      if (!key) throw new WorkflowError("credential_key_invalid", "P2W_ENCRYPTION_KEY must be 32 bytes as Base64 or hex");
      this.cachedKey = { key, keyId: keyIdOf(key), source: "env" };
      return this.cachedKey;
    }
    const path = workflowsKeyPath(this.options.agentDir);
    if (existsSync(path)) {
      const key = parseKey(readFileSync(path, "utf8"));
      if (!key) throw new WorkflowError("credential_key_invalid", `${path} does not hold a 32-byte key`);
      this.cachedKey = { key, keyId: keyIdOf(key), source: "file" };
      return this.cachedKey;
    }
    if (!create) return null;
    // Never replace a lost key while records exist: they would become unreadable for good.
    if (this.count() > 0) throw new WorkflowError("credential_decrypt_failed", "The credential key is missing; stored credentials cannot be read");
    const key = randomBytes(32);
    writePrivateFileAtomicSync(path, `${key.toString("base64")}\n`);
    this.cachedKey = { key, keyId: keyIdOf(key), source: "file" };
    return this.cachedKey;
  }

  keyStatus(): CredentialKeyStatus {
    let key: CredentialKey | null;
    try {
      key = this.loadKey(false);
    } catch {
      return "invalid_env";
    }
    const ids = (this.db.prepare(`SELECT DISTINCT key_id FROM credentials`).all() as { key_id: string }[]).map((row) => row.key_id);
    if (!key) return ids.length ? "missing" : "ok";
    const keyId = key.keyId;
    return ids.every((id) => id === keyId) ? "ok" : "mismatch";
  }

  list(type?: string): CredentialSummary[] {
    const rows = (type
      ? this.db.prepare(`SELECT id, name, type, created_at, updated_at FROM credentials WHERE type = ? ORDER BY name`).all(type)
      : this.db.prepare(`SELECT id, name, type, created_at, updated_at FROM credentials ORDER BY name`).all()) as unknown as CredentialRow[];
    return rows.map(toSummary);
  }

  summary(id: string): CredentialSummary | undefined {
    const row = this.db.prepare(`SELECT id, name, type, created_at, updated_at FROM credentials WHERE id = ?`).get(id) as CredentialRow | undefined;
    return row ? toSummary(row) : undefined;
  }

  private requireType(name: string): CredentialTypeDescription {
    const type = this.typeOf(name);
    if (!type) throw new WorkflowError("invalid_request", `Unknown credential type "${name}"`);
    return type;
  }

  private checkName(name: unknown, exceptId?: string): string {
    if (typeof name !== "string" || !name.trim()) throw new WorkflowError("invalid_request", "A credential needs a name");
    const trimmed = name.trim().slice(0, 128);
    const clash = this.db.prepare(`SELECT id FROM credentials WHERE name = ?`).get(trimmed) as { id: string } | undefined;
    if (clash && clash.id !== exceptId) throw new WorkflowError("credential_name_taken", `A credential named "${trimmed}" exists`);
    return trimmed;
  }

  create(input: { name: unknown; type: unknown; data: unknown }): CredentialSummary {
    const type = this.requireType(String(input.type ?? ""));
    const name = this.checkName(input.name);
    const data = cleanData(type, input.data && typeof input.data === "object" ? input.data as Record<string, unknown> : {});
    const key = present(this.loadKey(true), "The credential key");
    const id = newId();
    const now = new Date().toISOString();
    this.db.prepare(`INSERT INTO credentials (id, name, type, data_encrypted, key_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, name, type.name, encryptCredential(key.key, id, type.name, data), key.keyId, now, now);
    return present(this.summary(id), "The new credential");
  }

  /** Decrypted values; `credential_decrypt_failed` when the key does not fit. */
  decrypt(id: string): { summary: CredentialSummary; data: Record<string, unknown> } {
    const row = this.db.prepare(`SELECT id, name, type, data_encrypted, key_id, created_at, updated_at FROM credentials WHERE id = ?`).get(id) as
      { id: string; name: string; type: string; data_encrypted: Uint8Array; key_id: string; created_at: string; updated_at: string } | undefined;
    if (!row) throw new WorkflowError("missing_credential", "The credential does not exist");
    const key = this.loadKey(false);
    if (!key || key.keyId !== row.key_id) {
      throw new WorkflowError("credential_decrypt_failed", `Credential "${row.name}" was encrypted with another key`);
    }
    try {
      return {
        summary: { id: row.id, name: row.name, type: row.type, createdAt: row.created_at, updatedAt: row.updated_at },
        data: decryptCredential(key.key, row.id, row.type, row.data_encrypted),
      };
    } catch {
      throw new WorkflowError("credential_decrypt_failed", `Credential "${row.name}" could not be decrypted`);
    }
  }

  /** The API view: secrets as "__secret__" (empty secrets stay empty). */
  masked(id: string): CredentialSummary & { data: Record<string, unknown> } {
    const { summary, data } = this.decrypt(id);
    const type = this.typeOf(summary.type);
    const masked = { ...data };
    for (const field of [...(type?.secretFields ?? []), ...(type?.internalFields ?? [])]) {
      if (typeof masked[field] === "string" && masked[field]) masked[field] = SECRET_PLACEHOLDER;
    }
    return { ...summary, data: masked };
  }

  update(id: string, input: { name?: unknown; data?: unknown }): CredentialSummary {
    const { summary, data: current } = this.decrypt(id);
    const type = this.requireType(summary.type);
    const name = input.name === undefined ? summary.name : this.checkName(input.name, id);
    let data = current;
    if (input.data && typeof input.data === "object") {
      const incoming = { ...(input.data as Record<string, unknown>) };
      for (const [field, value] of Object.entries(incoming)) {
        if (value === SECRET_PLACEHOLDER) incoming[field] = current[field];
      }
      data = cleanData(type, { ...current, ...incoming });
    }
    const key = present(this.loadKey(false), "The credential key");
    this.db.prepare(`UPDATE credentials SET name = ?, data_encrypted = ?, key_id = ?, updated_at = ? WHERE id = ?`)
      .run(name, encryptCredential(key.key, id, type.name, data), key.keyId, new Date().toISOString(), id);
    return present(this.summary(id), "The credential");
  }

  delete(id: string): boolean {
    return Number(this.db.prepare(`DELETE FROM credentials WHERE id = ?`).run(id).changes) > 0;
  }

  /** Re-encrypts every record with `next` in one transaction (pi-web workflows rotate-key). */
  rotate(next: Buffer): number {
    const rows = this.db.prepare(`SELECT id FROM credentials`).all() as { id: string }[];
    const decrypted = rows.map((row) => ({ id: row.id, ...this.decrypt(row.id) }));
    const keyId = keyIdOf(next);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const update = this.db.prepare(`UPDATE credentials SET data_encrypted = ?, key_id = ? WHERE id = ?`);
      for (const record of decrypted) update.run(encryptCredential(next, record.id, record.summary.type, record.data), keyId, record.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.cachedKey = undefined;
    return decrypted.length;
  }
}

/** Strings worth masking: every credential value of at least 6 characters (12 §3). */
export function secretStrings(data: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const value of Object.values(data)) {
    if (typeof value !== "string" || value.length < 6) continue;
    out.push(value);
    // A JSON value (an OAuth2 token record): its strings too.
    if (value.startsWith("{")) {
      try {
        for (const inner of Object.values(JSON.parse(value) as Record<string, unknown>)) if (typeof inner === "string" && inner.length >= 6) out.push(inner);
      } catch {
        // not JSON
      }
    }
  }
  return out;
}
