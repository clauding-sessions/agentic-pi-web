// pi's `<agent dir>/auth.json` (docs/providers.md): the credentials `/login`
// and `pi auth login` store. Pi2Web never writes it (pi's CLI does) and keeps
// nothing from it but each provider's credential type: the panel must tell a
// sign-in from a stored key. The values are dropped as the file is parsed.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "@pi2web/shared/is-record";

const MAX_AUTH_BYTES = 4 * 1024 * 1024;

export type CredentialType = "api_key" | "oauth";

export class AuthJsonError extends Error {
  override name = "AuthJsonError";
}

/** Provider id → type of its stored credential; empty when there is no file. */
export async function readCredentialTypes(agentDir: string): Promise<Map<string, CredentialType>> {
  let handle;
  try {
    handle = await open(join(agentDir, "auth.json"), constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw new AuthJsonError("auth.json cannot be read");
  }
  let parsed: unknown;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_AUTH_BYTES) throw new AuthJsonError("auth.json is not a readable file");
    const text = (await handle.readFile("utf8")).replace(/^\uFEFF/, "");
    if (!text.trim()) return new Map();
    // The reviver keeps only what the types need; secrets never reach the result.
    parsed = JSON.parse(text, function (key, value: unknown) {
      return key === "" || key === "type" || isRecord(value) ? value : undefined;
    });
  } catch (error) {
    if (error instanceof AuthJsonError) throw error;
    throw new AuthJsonError("auth.json is not valid JSON");
  } finally {
    await handle.close();
  }
  if (!isRecord(parsed)) throw new AuthJsonError("auth.json is not a JSON object");
  const types = new Map<string, CredentialType>();
  for (const [id, entry] of Object.entries(parsed)) {
    const type = isRecord(entry) ? entry.type : undefined;
    if (type === "api_key" || type === "oauth") types.set(id, type);
  }
  return types;
}
