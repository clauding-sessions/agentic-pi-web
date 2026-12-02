// Reading the two `mcp.json` files as pi parses them (Pi Web's
// lib/mcp-config-read.ts, file part). The global file is the user's own: a
// link is followed wherever it leads. The project file is a repository's and
// may be read before anyone trusted it: a link in it, or in `.pi/` above it,
// counts only when its real path stays in the file scope, a dangling one is
// refused, the file is opened without following a link swapped in since and
// without blocking on a FIFO, and it is read only up to 1 MiB and 200
// servers. Nothing is resolved or run.
import { createHmac, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { FileScope } from "@pi2web/files";
import type { McpConfigFileInfo, McpConfigFileProblem } from "@pi2web/shared/mcp-api-types";
import { isRecord } from "@pi2web/shared/is-record";

export const PROJECT_MCP_CONFIG_MAX_BYTES = 1024 * 1024;
export const MCP_PROJECT_MAX_SERVERS = 200;
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;

export const globalMcpConfigPath = (agentDir: string) => join(agentDir, "mcp.json");
export const projectMcpConfigPath = (cwd: string) => join(cwd, ".pi", "mcp.json");
const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const message = (error: unknown) => (error instanceof Error ? error.message.replace(/^[A-Z]+: /, "") : "cannot be read");

export type ResolvedConfigFileRead =
  | { ok: true; text: string; mode: number }
  | { ok: false; reason: Extract<McpConfigFileProblem["reason"], "not-a-file" | "too-large" | "unreadable">; error: string; code?: string };

/** The file at `realPath` (no link left in it), checked through what was opened. */
export async function readResolvedConfigFile(realPath: string, maxBytes: number | undefined): Promise<ResolvedConfigFileRead> {
  let handle;
  try {
    handle = await open(realPath, OPEN_FLAGS);
    const info = await handle.stat();
    const mode = info.mode & 0o777;
    if (!info.isFile()) return { ok: false, reason: "not-a-file", error: "not a regular file" };
    if (maxBytes !== undefined && info.size > maxBytes) return { ok: false, reason: "too-large", error: `larger than ${maxBytes} bytes` };
    const text = await handle.readFile("utf8");
    // A file that grew past the limit since the check is not parsed.
    if (maxBytes !== undefined && Buffer.byteLength(text) > maxBytes) return { ok: false, reason: "too-large", error: `larger than ${maxBytes} bytes` };
    return { ok: true, text, mode };
  } catch (error) {
    const errno = code(error);
    return { ok: false, reason: "unreadable", error: message(error), ...(errno ? { code: errno } : {}) };
  } finally {
    await handle?.close();
  }
}

const isLink = (path: string) => lstat(path).then((s) => s.isSymbolicLink(), () => false);
const realOrSame = (path: string) => realpath(path).catch(() => path);

export type ProjectMcpConfigLocation =
  | { kind: "found"; path: string; realPath: string }
  | { kind: "missing"; path: string }
  | { kind: "refused"; path: string; realPath?: string; reason: Extract<McpConfigFileProblem["reason"], "link-dangling" | "link-outside" | "unreadable">; error: string };

/** The project file under the link rule; Settings › MCP reads, and the writer writes, only what this lets through. */
export async function locateProjectMcpConfig(cwd: string, scope: FileScope): Promise<ProjectMcpConfigLocation> {
  const path = projectMcpConfigPath(cwd);
  if (path.split("/").includes("..")) return { kind: "refused", path, reason: "unreadable", error: "the path has a .. segment" };
  let realPath: string;
  try {
    realPath = await realpath(path);
  } catch (error) {
    if (await isLink(path)) return { kind: "refused", path, reason: "link-dangling", error: "a symbolic link to nothing" };
    if (code(error) !== "ENOENT") return { kind: "refused", path, reason: "unreadable", error: message(error) };
    return { kind: "missing", path };
  }
  if (!(await scope.allows(realPath))) return { kind: "refused", path, realPath, reason: "link-outside", error: "a symbolic link outside the folders Pi2Web may read" };
  return { kind: "found", path, realPath };
}

/** Where a project file that does not exist yet is created: in the real `.pi/`, which must be in the scope too. */
export async function projectMcpConfigCreatePath(cwd: string, scope: FileScope): Promise<{ ok: true; realPath: string } | { ok: false; reason: "link-dangling" | "link-outside" | "unreadable"; error: string }> {
  const dir = join(cwd, ".pi");
  let realDir: string;
  try {
    realDir = await realpath(dir);
  } catch (error) {
    if (await isLink(dir)) return { ok: false, reason: "link-dangling", error: "a symbolic link to nothing" };
    if (code(error) !== "ENOENT") return { ok: false, reason: "unreadable", error: message(error) };
    try {
      realDir = join(await realpath(cwd), ".pi");
    } catch (cwdError) {
      return { ok: false, reason: "unreadable", error: message(cwdError) };
    }
  }
  if (!(await scope.allows(realDir))) return { ok: false, reason: "link-outside", error: "a symbolic link outside the folders Pi2Web may read" };
  return { ok: true, realPath: join(realDir, "mcp.json") };
}

export interface ReadFile {
  info: McpConfigFileInfo;
  text?: string;
}

async function readResolved(info: McpConfigFileInfo, realPath: string, maxBytes: number | undefined): Promise<ReadFile> {
  const read = await readResolvedConfigFile(realPath, maxBytes);
  info.exists = true;
  if (read.ok) return { info, text: read.text };
  info.problems.push({ reason: read.reason, error: read.error });
  return { info };
}

export async function readGlobalMcpFile(agentDir: string): Promise<ReadFile> {
  const path = globalMcpConfigPath(agentDir);
  const info: McpConfigFileInfo = { scope: "global", path, exists: false, problems: [] };
  let realPath: string;
  try {
    realPath = await realpath(path);
  } catch (error) {
    if (code(error) !== "ENOENT") {
      info.exists = true;
      info.problems.push({ reason: "unreadable", error: message(error) });
    }
    return { info };
  }
  if (realPath !== join(await realOrSame(agentDir), "mcp.json")) info.realPath = realPath;
  return readResolved(info, realPath, undefined);
}

export async function readProjectMcpFile(cwd: string, scope: FileScope): Promise<ReadFile> {
  const location = await locateProjectMcpConfig(cwd, scope);
  const info: McpConfigFileInfo = { scope: "project", path: location.path, exists: false, problems: [] };
  if (location.kind === "missing") return { info };
  if (location.realPath !== undefined && location.realPath !== join(await realOrSame(cwd), ".pi", "mcp.json")) info.realPath = location.realPath;
  if (location.kind === "refused") {
    info.exists = true;
    info.problems.push({ reason: location.reason, error: location.error });
    return { info };
  }
  return readResolved(info, location.realPath, PROJECT_MCP_CONFIG_MAX_BYTES);
}

/** The file's `mcpServers` entries as pi parses them (no byte-order mark stripped, as pi strips none). */
export function parseMcpConfigText(info: McpConfigFileInfo, text: string): [name: string, value: unknown][] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    info.problems.push({ reason: "unparsable", error: jsonErrorMessage(error) });
    return [];
  }
  if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
    info.problems.push({ reason: "invalid-shape", error: 'expected an object with an "mcpServers" object' });
    return [];
  }
  if (typeof parsed.autoEnableCodemode === "boolean") info.autoEnableCodemode = parsed.autoEnableCodemode;
  else if (parsed.autoEnableCodemode !== undefined) info.problems.push({ reason: "auto-enable-codemode-invalid", error: "autoEnableCodemode must be a boolean" });
  const entries = Object.entries(isRecord(parsed.mcpServers) ? parsed.mcpServers : {});
  if (info.scope === "project" && entries.length > MCP_PROJECT_MAX_SERVERS) {
    info.problems.push({ reason: "too-many-servers", error: `declares ${entries.length} servers, more than ${MCP_PROJECT_MAX_SERVERS}` });
    return [];
  }
  return entries;
}

/**
 * The parser's message without the source text it quotes: V8 quotes up to
 * twenty characters around an unexpected token, often part of a literal
 * secret. Messages that give a position quote nothing and are kept.
 */
export function jsonErrorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : "";
  if (!text.includes('"')) return text || "Not valid JSON";
  const token = /^Unexpected token '([\s\S])'/.exec(text)?.[1];
  if (token === undefined) return "Not valid JSON";
  return /[\p{P}\p{S}]/u.test(token) ? `Unexpected token '${token}' in JSON` : "Unexpected token in JSON";
}

/** The keys pi's OAuth store uses for a server: by namespace and URL, and by the URL alone as older versions wrote. */
export function mcpOAuthStoreKeys(name: string, url: string): { key: string; legacyKey: string } {
  const legacyKey = String(new URL(url));
  return { key: `mcp__${name.replace(/-/g, "_")}|${legacyKey}`, legacyKey };
}

/** The URL a server signs in at: an entry with a `url`, no `auth` and no Authorization header. */
export function mcpOAuthUrl(config: unknown): string | undefined {
  if (!isRecord(config) || !("url" in config) || typeof config.url !== "string" || config.auth) return undefined;
  const headers = isRecord(config.headers) ? Object.keys(config.headers) : [];
  return headers.some((h) => h.toLowerCase() === "authorization") ? undefined : config.url;
}

export type McpAuthState = Map<string, { signedIn: boolean }>;

/** What `mcp-auth.json` holds, by pi's keys; read raw, never locked or created; undefined when unreadable. */
export async function readMcpAuthState(agentDir: string): Promise<McpAuthState | undefined> {
  const state: McpAuthState = new Map();
  let text: string;
  try {
    text = await readFile(join(agentDir, "mcp-auth.json"), "utf8");
  } catch (error) {
    return code(error) === "ENOENT" ? state : undefined;
  }
  try {
    const parsed: unknown = text.trim() ? JSON.parse(text) : {};
    if (isRecord(parsed)) {
      for (const [key, value] of Object.entries(parsed)) state.set(key, { signedIn: isRecord(value) && isRecord(value.tokens) && typeof value.tokens.access_token === "string" });
    }
    return state;
  } catch {
    return undefined;
  }
}

export function authStateOf(state: McpAuthState, name: string, url: string): { signedIn: boolean; stored: boolean } | undefined {
  try {
    const { key, legacyKey } = mcpOAuthStoreKeys(name, url);
    const record = state.get(key) ?? state.get(legacyKey);
    return { signedIn: record?.signedIn ?? false, stored: record !== undefined };
  } catch {
    return undefined;
  }
}

const CONFIG_KEY_SECRET = randomBytes(32);

/** JSON with sorted keys, at most 64 levels deep (a repository's file can nest far deeper). */
function canonicalJson(value: unknown, depth = 0): string {
  if (Array.isArray(value) || isRecord(value)) {
    if (depth >= 64) return "<too deep>";
    if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item, depth + 1)).join(",")}]`;
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], depth + 1)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** What identifies an entry's content: an HMAC under a per-process key, never the JSON, which holds literal values. */
export function mcpConfigKey(value: unknown): string {
  return createHmac("sha256", CONFIG_KEY_SECRET).update(canonicalJson(value)).digest("base64url");
}
