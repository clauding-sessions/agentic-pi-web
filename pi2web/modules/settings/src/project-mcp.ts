// What a project's `.pi/mcp.json` declares, for the trust dialog to list
// before anyone trusts the folder: read from the file only, nothing resolved
// or run (decided with the user, 2026-12-01: a simple listing now, T6.5
// brings pi's full reading). No literal value leaves the server: env and
// header names only, no arguments or URL; `!command` values and `${VAR}`
// references are named, since trusting runs or reads them.
import { createHmac, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { FileScope } from "@pi2web/files";

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_SERVERS = 200;
const CONFIG_KEY = randomBytes(32);
const OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure"] as const;

type FieldKind = "env" | "header" | "oauth-client-secret";
interface FieldRef {
  kind: FieldKind;
  name?: string;
}

export interface ProjectMcpListing {
  mcpFile?: { scope: "project"; path: string; realPath?: string; exists: boolean; problems: { reason: string; error: string }[] };
  mcpServers: Record<string, unknown>[];
  mcpError?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

function fields(entry: Record<string, unknown>): { commandFields: FieldRef[]; variableReferences: (FieldRef & { variables: string[] })[] } {
  const commandFields: FieldRef[] = [];
  const variableReferences: (FieldRef & { variables: string[] })[] = [];
  const look = (kind: FieldKind, name: string | undefined, value: unknown) => {
    if (typeof value !== "string") return;
    const ref: FieldRef = name === undefined ? { kind } : { kind, name };
    if (value.trimStart().startsWith("!")) return void commandFields.push(ref);
    const variables = [...new Set([...value.matchAll(VARIABLE)].map((m) => m[1] ?? m[2] ?? ""))].filter(Boolean);
    if (variables.length > 0) variableReferences.push({ ...ref, variables });
  };
  if (isRecord(entry.env)) for (const [name, value] of Object.entries(entry.env)) look("env", name, value);
  if (isRecord(entry.headers)) for (const [name, value] of Object.entries(entry.headers)) look("header", name, value);
  if (isRecord(entry.oauth)) look("oauth-client-secret", undefined, entry.oauth.clientSecret);
  return { commandFields, variableReferences };
}

function describe(name: string, entry: unknown, sourcePath: string): Record<string, unknown> {
  const configKey = createHmac("sha256", CONFIG_KEY).update(JSON.stringify([name, entry])).digest("hex");
  const base = { name, scope: "project", sourcePath, configKey, validated: false, envNames: [] as string[], headerNames: [] as string[], usesOAuth: false, commandFields: [], variableReferences: [], masked: false };
  if (!isRecord(entry)) return { ...base, enabled: true, notAnObject: true };
  const http = "url" in entry;
  const override = !("command" in entry) && !http && !("type" in entry);
  const headerNames = isRecord(entry.headers) ? Object.keys(entry.headers) : [];
  return {
    ...base,
    enabled: entry.enabled !== false,
    ...(override ? { override: { keys: OVERRIDE_KEYS.filter((k) => k in entry) } } : { transport: http ? "http" : "stdio" }),
    ...(typeof entry.description === "string" ? { description: entry.description.slice(0, 1000) } : {}),
    ...(typeof entry.cwd === "string" ? { cwd: entry.cwd.slice(0, 4096) } : {}),
    envNames: isRecord(entry.env) ? Object.keys(entry.env) : [],
    headerNames,
    usesOAuth: http && !("auth" in entry) && !headerNames.some((h) => h.toLowerCase() === "authorization"),
    ...fields(entry),
    // Command, arguments and URL are not sent: they may carry secrets.
    masked: "command" in entry || "args" in entry || http,
  };
}

const problem = (path: string, reason: string, error: string, extra: { realPath?: string } = {}): ProjectMcpListing => ({
  mcpFile: { scope: "project", path, ...extra, exists: true, problems: [{ reason, error }] },
  mcpServers: [],
});

export async function readProjectMcp(cwd: string, scope: FileScope): Promise<ProjectMcpListing> {
  const path = join(cwd, ".pi", "mcp.json");
  const info = await lstat(path).catch(() => undefined);
  if (!info) return { mcpFile: { scope: "project", path, exists: false, problems: [] }, mcpServers: [] };
  const realPath = await realpath(path).catch(() => undefined);
  if (!realPath) return problem(path, "link-dangling", "The file is a link to nothing");
  const extra = realPath !== path ? { realPath } : {};
  if (!(await scope.allows(realPath))) return problem(path, "link-outside", "The file leads outside the project", extra);
  let handle;
  try {
    handle = await open(realPath, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return problem(path, "unreadable", "The file cannot be read", extra);
  }
  try {
    const fileInfo = await handle.stat();
    if (!fileInfo.isFile()) return problem(path, "not-a-file", "Not a file", extra);
    if (fileInfo.size > MAX_FILE_BYTES) return problem(path, "too-large", "The file is larger than 1 MiB", extra);
    let parsed: unknown;
    try {
      parsed = JSON.parse((await handle.readFile("utf8")).replace(/^\uFEFF/, ""));
    } catch {
      return problem(path, "unparsable", "The file is not JSON", extra);
    }
    if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) return problem(path, "invalid-shape", "No mcpServers object", extra);
    const entries = Object.entries(parsed.mcpServers);
    if (entries.length > MAX_SERVERS) return problem(path, "too-many-servers", "More servers than are listed", extra);
    return { mcpFile: { scope: "project", path, ...extra, exists: true, problems: [] }, mcpServers: entries.map(([name, entry]) => describe(name, entry, path)) };
  } finally {
    await handle.close();
  }
}
