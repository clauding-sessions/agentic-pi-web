// The `mcp.json` writer (Pi Web's lib/mcp-config-file.ts). pi's editors
// (`extensions/mcp/config.js`) are the semantics: the file is parsed, the edit
// applied to the parsed object, the whole document written back with the
// indentation of its first indented line and a trailing newline; `enabled:
// true` and `exposure: "codemode"` delete their key except in a project
// override; every other key is kept. Added: pi's lock (`<file>.lock`, as for
// settings.json), an atomic write through any link (a temporary file in the
// real folder, renamed over the real path), the mode (0600 for the global
// file, which may hold literal secrets; a project file keeps its mode, 0644
// when new), and a typed refusal that leaves a file it cannot parse untouched.
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readlink, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { FileScope } from "@pi2web/files";
import { withPiLock, PiLockError } from "@pi2web/pi-config";
import type { McpExposure } from "@pi2web/shared/mcp-types";
import { isRecord } from "@pi2web/shared/is-record";
import { globalMcpConfigPath, jsonErrorMessage, locateProjectMcpConfig, PROJECT_MCP_CONFIG_MAX_BYTES, projectMcpConfigCreatePath, readResolvedConfigFile } from "./files.ts";
import { isMcpOverrideEntry } from "./validate.ts";

export type McpConfigFileTarget = { scope: "global"; agentDir: string } | { scope: "project"; cwd: string; fileScope: FileScope };

export type McpConfigWriteReason = "unparsable" | "invalid-shape" | "server-missing" | "name-taken" | "link-dangling" | "link-outside" | "not-a-file" | "too-large" | "locked" | "unreadable";

/** A refused write: nothing was written. `path` is the configured path, as the panel shows it. */
export class McpConfigWriteError extends Error {
  override name = "McpConfigWriteError";
  readonly reason: McpConfigWriteReason;
  readonly path: string;
  readonly serverName?: string;
  constructor(reason: McpConfigWriteReason, path: string, message: string, serverName?: string) {
    super(message);
    [this.reason, this.path] = [reason, path];
    if (serverName !== undefined) this.serverName = serverName;
  }
}

/** An own property only, so a server named `__proto__` is never read off the prototype. */
export const ownServerEntry = (servers: Record<string, unknown> | undefined, name: string): unknown =>
  servers !== undefined && Object.hasOwn(servers, name) ? servers[name] : undefined;

function defineEntry(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** pi's patch on one entry, in place; returns whether it changed (an entry already as asked keeps its file). */
export function patchMcpServerEntry(entry: Record<string, unknown>, patch: { enabled?: boolean; exposure?: McpExposure }): boolean {
  const keepDefaults = isMcpOverrideEntry(entry);
  let changed = false;
  const apply = (key: "enabled" | "exposure", value: unknown, isDefault: boolean) => {
    if (isDefault && !keepDefaults) {
      if (Object.hasOwn(entry, key)) changed = Reflect.deleteProperty(entry, key);
    } else if (entry[key] !== value) {
      defineEntry(entry, key, value);
      changed = true;
    }
  };
  if (patch.enabled !== undefined) apply("enabled", patch.enabled, patch.enabled);
  if (patch.exposure !== undefined) apply("exposure", patch.exposure, patch.exposure === "codemode");
  return changed;
}

/** Puts `entry` under `name`, appended as pi appends it, or at `index`, where a removal took it from. */
export function insertMcpServerEntry(document: Record<string, unknown>, name: string, entry: unknown, index?: number): void {
  const servers = isRecord(document.mcpServers) ? document.mcpServers : undefined;
  if (!servers) {
    const created: Record<string, unknown> = {};
    defineEntry(created, name, entry);
    defineEntry(document, "mcpServers", created);
    return;
  }
  const entries = Object.entries(servers);
  if (index === undefined || index >= entries.length) return defineEntry(servers, name, entry);
  entries.splice(Math.max(0, index), 0, [name, entry]);
  for (const key of Object.keys(servers)) Reflect.deleteProperty(servers, key);
  for (const [key, value] of entries) defineEntry(servers, key, value);
}

export function serializeMcpConfig(document: Record<string, unknown>, originalText: string | undefined): string {
  const indent = (originalText && /^([ \t]+)\S/m.exec(originalText)?.[1]) || "  ";
  return `${JSON.stringify(document, null, indent)}\n`;
}

export function parseMcpConfigDocument(text: string | undefined, path: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = text === undefined ? {} : JSON.parse(text);
  } catch (error) {
    throw new McpConfigWriteError("unparsable", path, `${path}: ${jsonErrorMessage(error)}`);
  }
  if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) {
    throw new McpConfigWriteError("invalid-shape", path, `${path}: expected an object with an "mcpServers" object`);
  }
  return parsed;
}

interface ResolvedTarget {
  path: string;
  realPath: string;
  maxBytes?: number;
  mode: (existing: number | undefined) => number;
  dirMode?: number;
}

const errno = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

/** The global file: a link is followed wherever it leads, a dangling one to the file it names. */
async function resolveGlobalTarget(agentDir: string): Promise<ResolvedTarget> {
  const path = globalMcpConfigPath(agentDir);
  const target = { path, mode: () => 0o600, dirMode: 0o700 };
  try {
    return { ...target, realPath: await realpath(path) };
  } catch (error) {
    if (errno(error) !== "ENOENT") throw new McpConfigWriteError("unreadable", path, `${path} cannot be read`);
  }
  let current = resolve(path);
  for (let hop = 0; hop < 40; hop++) {
    const link = await lstat(current).then((s) => s.isSymbolicLink(), () => false);
    if (!link) {
      const realDir = await realpath(dirname(current)).catch(() => dirname(current));
      return { ...target, realPath: join(realDir, basename(current)) };
    }
    current = resolve(dirname(current), await readlink(current));
  }
  throw new McpConfigWriteError("unreadable", path, `${path}: too many symbolic links`);
}

async function resolveProjectTarget(cwd: string, fileScope: FileScope): Promise<ResolvedTarget> {
  const location = await locateProjectMcpConfig(cwd, fileScope);
  const target = { path: location.path, maxBytes: PROJECT_MCP_CONFIG_MAX_BYTES, mode: (existing: number | undefined) => existing ?? 0o644 };
  if (location.kind === "refused") throw new McpConfigWriteError(location.reason, location.path, `${location.path}: ${location.error}`);
  if (location.kind === "found") return { ...target, realPath: location.realPath };
  const created = await projectMcpConfigCreatePath(cwd, fileScope);
  if (!created.ok) throw new McpConfigWriteError(created.reason, location.path, `${location.path}: ${created.error}`);
  return { ...target, realPath: created.realPath };
}

/** Replaces `realPath` atomically: a temporary file beside it, renamed over it. */
async function writeAtomic(realPath: string, text: string, mode: number): Promise<void> {
  const temporary = join(dirname(realPath), `.${basename(realPath)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(temporary, text, { encoding: "utf8", mode, flag: "wx" });
    await chmod(temporary, mode);
    await rename(temporary, realPath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export interface McpConfigDocument {
  document: Record<string, unknown>;
  servers: Record<string, unknown> | undefined;
  exists: boolean;
  path: string;
}

export interface McpConfigEditOutcome<T> {
  value: T;
  written: boolean;
  path: string;
}

/** Reads the file under pi's lock, lets `edit` change the parsed document, writes it back when it changed. */
export async function editMcpConfigFile<T>(target: McpConfigFileTarget, edit: (file: McpConfigDocument) => { changed: boolean; value: T }): Promise<McpConfigEditOutcome<T>> {
  const resolved = target.scope === "global" ? await resolveGlobalTarget(target.agentDir) : await resolveProjectTarget(target.cwd, target.fileScope);
  await mkdir(dirname(resolved.realPath), { recursive: true, ...(resolved.dirMode ? { mode: resolved.dirMode } : {}) });
  try {
    return await withPiLock(resolved.realPath, async () => {
      const read = await readResolvedConfigFile(resolved.realPath, resolved.maxBytes);
      if (!read.ok && read.code !== "ENOENT") throw new McpConfigWriteError(read.reason, resolved.path, `${resolved.path}: ${read.error}`);
      const text = read.ok ? read.text : undefined;
      const document = parseMcpConfigDocument(text, resolved.path);
      const servers = isRecord(document.mcpServers) ? document.mcpServers : undefined;
      const { changed, value } = edit({ document, servers, exists: text !== undefined, path: resolved.path });
      if (changed) await writeAtomic(resolved.realPath, serializeMcpConfig(document, text), resolved.mode(read.ok ? read.mode : undefined));
      return { value, written: changed, path: resolved.path };
    });
  } catch (error) {
    if (error instanceof PiLockError) throw new McpConfigWriteError("locked", resolved.path, `${resolved.path}: another process holds its lock`);
    throw error;
  }
}

export type McpEnabledOutcome<R extends string> =
  | { name: string; outcome: "changed" | "unchanged" | "missing" | "not-an-object" }
  | { name: string; outcome: "refused"; reason: R };

/** Turns the named servers on or off with one write; each name gets its own outcome. */
export function setMcpServersEnabled<R extends string = never>(target: McpConfigFileTarget, names: readonly string[], enabled: boolean, refuse?: (name: string, entry: Record<string, unknown>) => R | undefined): Promise<McpConfigEditOutcome<McpEnabledOutcome<R>[]>> {
  return editMcpConfigFile(target, ({ servers }) => {
    let changed = false;
    const outcomes = [...new Set(names)].map((name): McpEnabledOutcome<R> => {
      const entry = ownServerEntry(servers, name);
      if (entry === undefined) return { name, outcome: "missing" };
      if (!isRecord(entry)) return { name, outcome: "not-an-object" };
      const reason = refuse?.(name, entry);
      if (reason !== undefined) return { name, outcome: "refused", reason };
      const entryChanged = patchMcpServerEntry(entry, { enabled });
      changed ||= entryChanged;
      return { name, outcome: entryChanged ? "changed" : "unchanged" };
    });
    return { changed, value: outcomes };
  });
}

export function setMcpServerExposure(target: McpConfigFileTarget, name: string, exposure: McpExposure): Promise<McpConfigEditOutcome<McpEnabledOutcome<never>>> {
  return editMcpConfigFile<McpEnabledOutcome<never>>(target, ({ servers }) => {
    const entry = ownServerEntry(servers, name);
    if (entry === undefined) return { changed: false, value: { name, outcome: "missing" } };
    if (!isRecord(entry)) return { changed: false, value: { name, outcome: "not-an-object" } };
    const changed = patchMcpServerEntry(entry, { exposure });
    return { changed, value: { name, outcome: changed ? "changed" : "unchanged" } };
  });
}

/** A global server on or off in one project (pi's `/mcp` "Enable / Disable in this project"): an override entry. */
export function setMcpServerEnabledInProject(target: Extract<McpConfigFileTarget, { scope: "project" }>, name: string, enabled: boolean): Promise<McpConfigEditOutcome<McpEnabledOutcome<never>>> {
  return editMcpConfigFile<McpEnabledOutcome<never>>(target, ({ document, servers, path }) => {
    const existing = ownServerEntry(servers, name);
    if (existing === undefined) {
      const entry: Record<string, unknown> = {};
      patchMcpServerEntry(entry, { enabled });
      insertMcpServerEntry(document, name, entry);
      return { changed: true, value: { name, outcome: "changed" } };
    }
    if (!isRecord(existing)) return { changed: false, value: { name, outcome: "not-an-object" } };
    if (!isMcpOverrideEntry(existing)) throw new McpConfigWriteError("name-taken", path, `${path} already defines MCP server "${name}"`, name);
    const changed = patchMcpServerEntry(existing, { enabled });
    return { changed, value: { name, outcome: changed ? "changed" : "unchanged" } };
  });
}

export function removeMcpServer(target: McpConfigFileTarget, name: string): Promise<McpConfigEditOutcome<{ entry: unknown; index: number }>> {
  return editMcpConfigFile(target, ({ servers, path }) => {
    if (!servers || !Object.hasOwn(servers, name)) throw new McpConfigWriteError("server-missing", path, `${path} does not define MCP server "${name}"`, name);
    const index = Object.keys(servers).indexOf(name);
    const entry = servers[name];
    Reflect.deleteProperty(servers, name);
    return { changed: true, value: { entry, index } };
  });
}

/** Adds a server, refusing a name the file already defines (pi's editor would replace it). */
export function insertMcpServer(target: McpConfigFileTarget, name: string, entry: unknown, index?: number): Promise<McpConfigEditOutcome<void>> {
  return editMcpConfigFile(target, ({ document, servers, path }) => {
    if (ownServerEntry(servers, name) !== undefined) throw new McpConfigWriteError("name-taken", path, `${path} already defines MCP server "${name}"`, name);
    insertMcpServerEntry(document, name, entry, index);
    return { changed: true, value: undefined };
  });
}
