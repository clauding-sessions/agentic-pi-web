// pi's auth.json: one credential per provider id. Written the way pi's
// AuthStorage writes it: the file exists before it is locked, the lock is on
// its real path (so a linked auth.json shares pi's lock), the content is read
// again under the lock and written in place (0600 only when it is created).
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withPiLock } from "./lock.ts";

export type CredentialType = "api_key" | "oauth";

export class AuthFileError extends Error {
  override name = "AuthFileError";
}

export type CredentialRemoval = { status: "removed" } | { status: "not_found" } | { status: "type_mismatch"; storedType: string };

export function authJsonPath(agentDir: string): string {
  return join(agentDir, "auth.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** As pi reads it: an empty file holds nothing, a byte-order mark is not JSON. */
function parse(text: string): Record<string, unknown> {
  const content = text.replace(/^\uFEFF/, "");
  let data: unknown;
  try {
    data = content.trim() ? JSON.parse(content) : {};
  } catch {
    throw new AuthFileError("auth.json is not valid JSON");
  }
  if (!isRecord(data)) throw new AuthFileError("auth.json does not hold an object");
  return data;
}

function checkProvider(providerId: string): void {
  if (!providerId || providerId === "__proto__") throw new AuthFileError("Invalid provider id");
}

async function modifyAuth<T>(agentDir: string, change: (data: Record<string, unknown>) => { result: T; changed: boolean }): Promise<T> {
  const path = authJsonPath(agentDir);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, "{}", { encoding: "utf8", mode: 0o600, flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw new AuthFileError("auth.json cannot be created");
  });
  const real = await realpath(path).catch(() => {
    throw new AuthFileError("auth.json is a link to nothing");
  });
  return withPiLock(real, async () => {
    const data = parse(await readFile(real, "utf8"));
    const { result, changed } = change(data);
    if (changed) await writeFile(real, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    return result;
  });
}

/** The type of each stored credential, never its secret. A file pi cannot read lists none. */
export async function readCredentialTypes(agentDir: string): Promise<Map<string, CredentialType>> {
  const types = new Map<string, CredentialType>();
  let data: Record<string, unknown>;
  try {
    data = parse(await readFile(authJsonPath(agentDir), "utf8"));
  } catch {
    return types;
  }
  for (const [providerId, credential] of Object.entries(data)) {
    const type = isRecord(credential) ? credential.type : undefined;
    if (type === "api_key" || type === "oauth") types.set(providerId, type);
  }
  return types;
}

/** Stores a login's credential, replacing the provider's entry (pi's `modify`). */
export async function storeCredential(agentDir: string, providerId: string, credential: { type: CredentialType } & Record<string, unknown>): Promise<void> {
  checkProvider(providerId);
  await modifyAuth(agentDir, (data) => {
    Object.defineProperty(data, providerId, { value: credential, enumerable: true, writable: true, configurable: true });
    return { result: undefined, changed: true };
  });
}

/**
 * Removes the provider's credential only when it is of `expectedType`, under
 * pi's lock: a page that still shows an API key cannot remove a sign-in made
 * since, nor the other way round.
 */
export async function removeCredentialIfType(agentDir: string, providerId: string, expectedType: CredentialType): Promise<CredentialRemoval> {
  checkProvider(providerId);
  return modifyAuth<CredentialRemoval>(agentDir, (data) => {
    if (!Object.hasOwn(data, providerId)) return { result: { status: "not_found" }, changed: false };
    const credential = data[providerId];
    const storedType = isRecord(credential) && typeof credential.type === "string" ? credential.type : "unknown";
    if (storedType !== expectedType) return { result: { status: "type_mismatch", storedType }, changed: false };
    Reflect.deleteProperty(data, providerId);
    return { result: { status: "removed" }, changed: true };
  });
}
