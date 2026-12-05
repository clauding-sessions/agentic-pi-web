// What every MCP route checks (Pi Web's lib/mcp-entry-request.ts). Refusals
// are `{ error, reason, ...params }`: `error` an English diagnostic, `reason`
// a code the panel translates. A project file is written, tested or signed in
// to only while a decision (exact or inherited) trusts the folder; a folder
// that needs no trust gets `trusted` without any decision, which does not count.
import { stat } from "node:fs/promises";
import type { FileScope } from "@pi2web/files";
import { TrustStore, TrustUnreadableError } from "@pi2web/pi-config";
import type { McpErrorResponse, McpRefusalReason } from "@pi2web/shared/mcp-api-responses";
import type { McpScope } from "@pi2web/shared/mcp-api-types";
import { findWebPasswordField } from "@pi2web/shared/mcp-config-values";
import type { McpServerConfig } from "@pi2web/shared/mcp-types";
import { isRecord } from "@pi2web/shared/is-record";
import { McpConfigWriteError, type McpConfigFileTarget } from "./config-file.ts";
import { readMcpServerDefinition, readMcpServerEntry } from "./describe.ts";
import { VALUE_PARSERS } from "./validate.ts";

export type Params = Omit<McpErrorResponse, "error" | "reason">;

/**
 * A typed refusal: the whole answer of a request, or one server's result in a
 * bulk switch. Helpers return it; the MCP services throw it (`must`), and the
 * MCP controllers answer it with `body()` and its status.
 */
export class Refusal extends Error {
  override name = "Refusal";
  readonly status: number;
  readonly reason: McpRefusalReason;
  readonly error: string;
  readonly params: Params;
  constructor(status: number, reason: McpRefusalReason, error: string, params: Params = {}) {
    super(error);
    [this.status, this.reason, this.error, this.params] = [status, reason, error, params];
  }
  body(): McpErrorResponse {
    return { error: this.error, reason: this.reason, ...this.params };
  }
  item(server: { scope: McpScope; name: string }) {
    return { ...server, error: this.error, reason: this.reason };
  }
}

/** The value, or the refusal thrown. */
export function must<T>(value: T | Refusal): T {
  if (value instanceof Refusal) throw value;
  return value;
}

export interface McpProject {
  cwd: string;
  scope: FileScope;
}

/** The panel's folder: absolute, in the file scope, a directory. */
export async function validateProject(value: unknown, scope: FileScope): Promise<McpProject | Refusal> {
  if (typeof value !== "string" || !value.startsWith("/") || value.includes("\0") || value.split("/").includes("..")) return new Refusal(400, "cwd-invalid", "cwd must be an absolute path");
  if (!(await scope.allows(value))) return new Refusal(403, "cwd-denied", "Access denied");
  if (!(await stat(value).then((s) => s.isDirectory(), () => false))) return new Refusal(400, "cwd-not-directory", "cwd must be a directory");
  return { cwd: value, scope };
}

export const readScope = (value: unknown): McpScope | undefined => (value === "global" || value === "project" ? value : undefined);
export const readName = (value: unknown): string | undefined => (typeof value === "string" && value.length > 0 && value.length <= 1024 ? value : undefined);

/** Refused unless a decision trusts the project. */
export async function projectTrustRefusal(cwd: string, agentDir: string, home: string, message = "The project is not trusted, so Pi2Web does not start its MCP servers"): Promise<Refusal | undefined> {
  try {
    const status = await new TrustStore(agentDir).status(cwd, home);
    if (status.decisionError !== undefined) return new Refusal(409, "trust-unreadable", status.decisionError);
    return status.decision === true ? undefined : new Refusal(403, "project-untrusted", message);
  } catch (error) {
    return new Refusal(409, "trust-unreadable", error instanceof TrustUnreadableError ? error.message : "trust.json cannot be read");
  }
}

/** Where a write to `scope` goes; a project file only while a decision trusts the folder. */
export async function writeTarget(scope: McpScope, project: McpProject | undefined, agentDir: string, home: string): Promise<McpConfigFileTarget | Refusal> {
  if (scope === "global") return { scope: "global", agentDir };
  if (!project) return new Refusal(400, "invalid-request", "A project server needs the project's cwd");
  const refused = await projectTrustRefusal(project.cwd, agentDir, home, "The project is not trusted, so its .pi/mcp.json is not changed");
  return refused ?? { scope: "project", cwd: project.cwd, fileScope: project.scope };
}

/** A writer refusal: 409 for a file state the user can fix, 500 for anything else. */
export function writeRefusal(error: unknown): Refusal {
  if (error instanceof McpConfigWriteError) {
    const params = { path: error.path, ...(error.serverName !== undefined ? { name: error.serverName } : {}) };
    return error.reason === "unreadable" ? new Refusal(500, "internal", error.message, params) : new Refusal(409, error.reason, error.message, params);
  }
  return new Refusal(500, "internal", "The file could not be written");
}

export interface ConnectableEntry {
  scope: McpScope;
  name: string;
  sourcePath: string;
  configKey: string;
  config: McpServerConfig;
  /** A project entry that only overrides the global server of its name. */
  override: boolean;
}

/**
 * The entry a Test or sign-in connects: read from its file (never a config
 * from the browser), valid as pi loads it, not referencing P2W_PASSWORD, and
 * for a project entry in a folder a decision trusts.
 */
export async function readConnectableEntry(options: { agentDir: string; home: string; scope: McpScope; name: string; project?: McpProject }): Promise<ConnectableEntry | Refusal> {
  const { agentDir, home, scope, name, project } = options;
  if (scope === "project" && !project) return new Refusal(400, "invalid-request", "A project server needs the project's cwd");
  if (scope === "project" && project) {
    const refused = await projectTrustRefusal(project.cwd, agentDir, home);
    if (refused) return refused;
  }
  const read = await readMcpServerEntry({ agentDir, scope, name, ...(project ? { project } : {}) });
  if (!read.ok) {
    const params = { path: read.path, ...(read.reason === "server-missing" ? { name } : {}) };
    return read.reason === "unreadable" ? new Refusal(500, "internal", read.error, params) : new Refusal(409, read.reason, read.error, params);
  }
  if (!isRecord(read.value)) return new Refusal(409, "entry-not-object", `${read.sourcePath} defines MCP server "${name}" as something other than an object`, { name });
  const listed = await readMcpServerDefinition({ agentDir, scope, name, ...(project ? { project } : {}) });
  if (!listed) return new Refusal(409, "server-missing", `MCP server "${name}" is not listed`, { name });
  if (listed.info.invalidError !== undefined || !listed.config) return new Refusal(409, "server-invalid", listed.info.invalidError ?? `MCP server "${name}" cannot be read`, { name });
  if (findWebPasswordField(listed.config, VALUE_PARSERS)) return new Refusal(409, "web-password", `"${name}" references P2W_PASSWORD, so Pi2Web does not connect it`, { name });
  return { scope, name, sourcePath: read.sourcePath, configKey: listed.info.configKey, config: listed.config, override: listed.info.override !== undefined };
}
