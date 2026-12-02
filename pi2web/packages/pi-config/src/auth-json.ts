// pi's auth.json (docs/providers.md): the credentials a login stores. pi's
// public extension API runs a provider's login but does not store its result,
// so Pi2Web writes the file the way pi's AuthStorage does (PLAN §8 E30): under
// pi's lock on the resolved file, the whole file read again, only the one
// provider's entry changed, written in place (`0600` when created, so modes
// and ACLs an administrator set stay). A file pi could not read is never
// overwritten. Reads here return credential types, never values.
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withPiLock } from "./lock.ts";
import { displayPath } from "./settings.ts";

export type CredentialType = "api_key" | "oauth";
export type StoredCredential = { type: "api_key"; key?: string; env?: Record<string, string> } | ({ type: "oauth"; access: string; refresh: string; expires: number } & Record<string, unknown>);

export class AuthJsonError extends Error {
  override name = "AuthJsonError";
}

/** Names that would change an object's prototype rather than add an entry. */
const RESERVED = new Set(["__proto__", "constructor", "prototype"]);
export const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

export function authJsonPath(agentDir: string): string {
  return join(agentDir, "auth.json");
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** pi's own check of an entry (ReadOnlyAuthStorage.load): what pi would refuse is never written. */
export function isValidCredential(value: unknown): value is StoredCredential {
  if (!isRecord(value)) return false;
  if (value.type === "api_key") {
    const env = value.env;
    return (value.key === undefined || typeof value.key === "string") && (env === undefined || (isRecord(env) && Object.values(env).every((v) => typeof v === "string")));
  }
  return value.type === "oauth" && typeof value.access === "string" && typeof value.refresh === "string" && typeof value.expires === "number" && Number.isFinite(value.expires);
}

function parse(content: string, path: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(content.replace(/^\uFEFF/, "") || "{}");
  } catch {
    throw new AuthJsonError(`${displayPath(path)} is not valid JSON`);
  }
  if (!isRecord(data)) throw new AuthJsonError(`${displayPath(path)} is not a JSON object`);
  return data;
}

/** The type of each stored credential; an unreadable file counts as empty (the list still shows every provider). */
export async function readCredentialTypes(agentDir: string): Promise<Map<string, CredentialType>> {
  const types = new Map<string, CredentialType>();
  try {
    const data = parse(await readFile(authJsonPath(agentDir), "utf8"), authJsonPath(agentDir));
    for (const [id, entry] of Object.entries(data)) {
      if (isRecord(entry) && (entry.type === "api_key" || entry.type === "oauth")) types.set(id, entry.type);
    }
  } catch {
    // Missing, unreadable or damaged: no stored types.
  }
  return types;
}

/** The real file behind auth.json (pi locks the resolved path, so a linked auth.json shares one lock). */
async function target(agentDir: string): Promise<string> {
  const path = authJsonPath(agentDir);
  if (!(await lstat(path).catch(() => undefined))) return path;
  return realpath(path).catch(() => {
    throw new AuthJsonError(`${displayPath(path)} is a link to nothing`);
  });
}

async function modify<T>(agentDir: string, providerId: string, change: (data: Record<string, unknown>) => { result: T; write: boolean }): Promise<T> {
  if (!PROVIDER_ID.test(providerId) || RESERVED.has(providerId)) throw new AuthJsonError("Invalid provider id");
  const file = await target(agentDir);
  return withPiLock(file, async () => {
    const current = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw new AuthJsonError(`${displayPath(file)} cannot be read`);
    });
    const data = parse(current, file);
    const { result, write } = change(data);
    if (write) await writeFile(file, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    return result;
  });
}

/** Stores `credential` for `providerId`, replacing what was there (pi's login). */
export async function storeCredential(agentDir: string, providerId: string, credential: StoredCredential): Promise<void> {
  if (!isValidCredential(credential)) throw new AuthJsonError("pi would not accept this credential");
  await modify(agentDir, providerId, (data) => {
    data[providerId] = credential;
    return { result: undefined, write: true };
  });
}

export type RemovalResult = { status: "removed" } | { status: "not_found" } | { status: "type_mismatch"; storedType: string };

/** Removes the provider's credential when it is of `type` (Pi Web's logout and key removal). */
export function removeCredentialIfType(agentDir: string, providerId: string, type: CredentialType): Promise<RemovalResult> {
  return modify(agentDir, providerId, (data): { result: RemovalResult; write: boolean } => {
    const entry = Object.hasOwn(data, providerId) ? data[providerId] : undefined;
    if (entry === undefined) return { result: { status: "not_found" }, write: false };
    const storedType = isRecord(entry) && typeof entry.type === "string" ? entry.type : "unknown";
    if (storedType !== type) return { result: { status: "type_mismatch", storedType }, write: false };
    Reflect.deleteProperty(data, providerId);
    return { result: { status: "removed" }, write: true };
  });
}
