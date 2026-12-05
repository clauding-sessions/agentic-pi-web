// What Settings › MCP and the trust dialog list: each entry of the global and
// the project `mcp.json`, described from the files alone (Pi Web's
// lib/mcp-config-read.ts, describe part). Each file is read on its own, not
// merged as pi merges them, so a project entry never hides the global one it
// replaces; each entry is checked with pi's validator (validate.ts), and the
// loader's own refusals are applied in its order. No literal env or header
// value leaves the server; secret-looking parts of commands, arguments and
// URLs are masked, except a project's command and arguments while no decision
// trusts it: that is what trusting would run.
import type { FileScope } from "@pi2web/files";
import type { McpConfigFieldRef, McpConfigFileInfo, McpScope, McpServerInfo, McpTransportKind } from "@pi2web/shared/mcp-api-types";
import { findWebPasswordField, resolvedConfigValues } from "@pi2web/shared/mcp-config-values";
import { maskArgs, maskCommand, maskUrl } from "@pi2web/shared/mcp-secret-mask";
import type { McpServerConfig } from "@pi2web/shared/mcp-types";
import { isRecord } from "@pi2web/shared/is-record";
import { authStateOf, mcpConfigKey, parseMcpConfigText, readGlobalMcpFile, readMcpAuthState, readProjectMcpFile, type McpAuthState } from "./files.ts";
import { configValueVariableNames, isCommandConfigValue, isMcpOverrideEntry, mcpNamespace, validateMcpServerConfig, VALUE_PARSERS } from "./validate.ts";

export const MCP_OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure"] as const;

export interface DescribedServer {
  info: McpServerInfo;
  /** Whether pi loads it. */
  loads: boolean;
  /** `url` and a truthy `auth`, which pi refuses in a project file. */
  sendsProviderToken: boolean;
  /** The entry as written, or for an override the global entry with its keys. */
  value: unknown;
  /** pi's validated copy; absent when refused. */
  config?: McpServerConfig;
}

interface Context {
  authState: McpAuthState | undefined;
  revealProjectCommands: boolean;
}

/** HTTP whenever the entry has a `url` key, as pi's transport decides; a refused entry gets the validator's reading. */
function transportOf(config: Record<string, unknown>, refused: boolean): McpTransportKind | undefined {
  if (refused) {
    const { type } = config;
    if (typeof config.url === "string" && (type === undefined || type === "http" || type === "streamable-http")) return "http";
    if (typeof config.command === "string" && (type === undefined || type === "stdio")) return "stdio";
    return undefined;
  }
  return "url" in config ? "http" : "command" in config ? "stdio" : undefined;
}

const fieldRef = ({ kind, name }: McpConfigFieldRef): McpConfigFieldRef => (name === undefined ? { kind } : { kind, name });

export function describeServer(name: string, value: unknown, scope: McpScope, sourcePath: string, context: Context): DescribedServer {
  const validation = validateMcpServerConfig(name, value);
  const valid = typeof validation !== "string";
  const config: Record<string, unknown> = isRecord(value) ? value : {};
  const info: McpServerInfo = {
    name,
    scope,
    sourcePath,
    configKey: mcpConfigKey(valid ? validation : value),
    enabled: config.enabled !== false,
    validated: true,
    envNames: isRecord(config.env) ? Object.keys(config.env) : [],
    headerNames: isRecord(config.headers) ? Object.keys(config.headers) : [],
    usesOAuth: false,
    commandFields: [],
    variableReferences: [],
    masked: false,
  };
  if (!valid) info.invalidError = validation;
  if (!isRecord(value)) info.notAnObject = true;
  const transport = transportOf(config, !valid);
  if (transport) info.transport = transport;
  if (valid) {
    info.exposure = validation.exposure ?? "codemode";
    const overrides = validation.toolExposure ? Object.keys(validation.toolExposure).length : 0;
    if (overrides > 0) info.toolExposureCount = overrides;
  }
  if (typeof config.description === "string" && config.description.trim()) info.description = config.description;
  const reveal = scope === "project" && context.revealProjectCommands;
  if (typeof config.command === "string") {
    const command = reveal ? { value: config.command, masked: false } : maskCommand(config.command);
    info.command = command.value;
    info.masked ||= command.masked;
  }
  if (Array.isArray(config.args)) {
    const strings = config.args.filter((arg): arg is string => typeof arg === "string");
    const args = reveal ? { args: strings, masked: false } : maskArgs(strings);
    info.args = args.args;
    info.masked ||= args.masked;
  }
  if (typeof config.cwd === "string") info.cwd = config.cwd;
  if (typeof config.url === "string") {
    const url = maskUrl(config.url);
    info.url = url.value;
    info.masked ||= url.masked;
  }
  if (transport === "http" && isRecord(config.auth) && typeof config.auth.provider === "string" && config.auth.provider) info.authProvider = config.auth.provider;
  info.usesOAuth = transport === "http" && !config.auth && !info.headerNames.some((h) => h.toLowerCase() === "authorization");
  if (info.usesOAuth && context.authState && typeof config.url === "string") {
    const stored = authStateOf(context.authState, name, config.url);
    if (stored) [info.signedIn, info.oauthStateStored] = [stored.signedIn, stored.stored];
  }
  const values = resolvedConfigValues(config);
  info.commandFields = values.filter((f) => isCommandConfigValue(f.value)).map(fieldRef);
  info.variableReferences = values
    .filter((f) => !isCommandConfigValue(f.value))
    .map((f) => ({ ...fieldRef(f), variables: configValueVariableNames(f.value) }))
    .filter((r) => r.variables.length > 0);
  const webPassword = findWebPasswordField(config, VALUE_PARSERS);
  if (webPassword) info.webPasswordField = fieldRef(webPassword);
  return { info, loads: valid, sendsProviderToken: "url" in config && Boolean(config.auth), value, ...(valid ? { config: validation } : {}) };
}

/** Why pi skips a project override: no global server of its name that loads, or a key it may not set. */
export function mcpOverrideRefusal(name: string, value: Record<string, unknown>, hasBase: boolean): string | undefined {
  if (!hasBase) return `server "${name}" needs "command" or "url", or a global server to override`;
  return Object.keys(value).some((key) => !(MCP_OVERRIDE_KEYS as readonly string[]).includes(key))
    ? `server "${name}": an override can only set ${MCP_OVERRIDE_KEYS.join(", ")}`
    : undefined;
}

/** A project override, read as pi reads one: the global entry with its keys, validated again; masked as the global entry. */
function describeOverride(name: string, value: Record<string, unknown>, base: DescribedServer | undefined, sourcePath: string, context: Context): DescribedServer {
  const keys = MCP_OVERRIDE_KEYS.filter((key) => Object.hasOwn(value, key));
  const refused = mcpOverrideRefusal(name, value, base !== undefined);
  if (refused !== undefined || base === undefined) {
    const described = describeServer(name, value, "project", sourcePath, context);
    if (refused !== undefined) described.info.invalidError = refused;
    described.info.override = { keys };
    return { ...described, loads: false };
  }
  const merged = { ...(base.config ?? (isRecord(base.value) ? base.value : {})), ...value };
  const described = describeServer(name, merged, "project", sourcePath, { ...context, revealProjectCommands: false });
  described.info.override = { keys };
  return described;
}

/** pi's loader refusals beyond the validator, in its order: a clashing namespace, `auth` in a project file. */
function refuseAsLoaderDoes(described: DescribedServer[]): void {
  const loaded = new Set<string>();
  for (const server of described) {
    if (!server.loads || server.info.override) continue;
    const { info } = server;
    const clash = [...loaded].find((other) => other !== info.name && mcpNamespace(other) === mcpNamespace(info.name));
    if (clash !== undefined) {
      [info.invalidError, server.loads] = [`server "${info.name}" conflicts with "${clash}"`, false];
    } else if (info.scope === "project" && server.sendsProviderToken) {
      [info.invalidError, server.loads] = [`server "${info.name}": auth is only allowed in the global mcp.json`, false];
    } else loaded.add(info.name);
  }
}

export interface McpReadOptions {
  agentDir: string;
  project?: { cwd: string; scope: FileScope };
  /** No decision trusts the project: its commands and arguments are shown as written. */
  projectUntrusted?: boolean;
}

export async function describeConfigs(options: McpReadOptions): Promise<{ files: McpConfigFileInfo[]; described: DescribedServer[] }> {
  const context: Context = { authState: await readMcpAuthState(options.agentDir), revealProjectCommands: options.projectUntrusted === true };
  const files: McpConfigFileInfo[] = [];
  const described: DescribedServer[] = [];
  const global = await readGlobalMcpFile(options.agentDir);
  files.push(global.info);
  if (global.text !== undefined) for (const [name, value] of parseMcpConfigText(global.info, global.text)) described.push(describeServer(name, value, "global", global.info.path, context));
  refuseAsLoaderDoes(described);
  if (options.project) {
    const loadedGlobals = new Map(described.filter((s) => s.loads).map((s) => [s.info.name, s]));
    const project = await readProjectMcpFile(options.project.cwd, options.project.scope);
    files.push(project.info);
    if (project.text !== undefined) {
      for (const [name, value] of parseMcpConfigText(project.info, project.text)) {
        described.push(isMcpOverrideEntry(value) ? describeOverride(name, value, loadedGlobals.get(name), project.info.path, context) : describeServer(name, value, "project", project.info.path, context));
      }
    }
    refuseAsLoaderDoes(described);
  }
  // A project entry pi loads replaces the global one of its name, or with an override changes it.
  const projectEntries = described.filter(({ info, loads }) => info.scope === "project" && loads);
  const replaced = new Set(projectEntries.filter(({ info }) => !info.override).map(({ info }) => info.name));
  const overridden = new Set(projectEntries.filter(({ info }) => info.override).map(({ info }) => info.name));
  for (const { info } of described) {
    if (info.scope === "global" && replaced.has(info.name)) info.shadowedByProject = true;
    if (info.scope === "global" && overridden.has(info.name)) info.overriddenByProject = true;
    if (info.scope === "project" && !info.override && described.some((d) => d.info.scope === "global" && d.info.name === info.name && d.info.shadowedByProject)) info.replacesGlobal = true;
  }
  return { files, described };
}

/** Entry `name` of `scope` with the config a session would connect; undefined when not listed. */
export async function readMcpServerDefinition(options: McpReadOptions & { scope: McpScope; name: string }): Promise<DescribedServer | undefined> {
  return (await describeConfigs(options)).described.find(({ info }) => info.scope === options.scope && info.name === options.name);
}

export type McpServerEntryRead =
  | { ok: true; value: unknown; sourcePath: string }
  | { ok: false; reason: Exclude<McpConfigFileInfo["problems"][number]["reason"], "auto-enable-codemode-invalid"> | "server-missing"; error: string; path: string };

/** One entry as its file holds it (literal values included), under the listing's rules; for a route, never the browser. */
export async function readMcpServerEntry(options: { agentDir: string; scope: McpScope; name: string; project?: { cwd: string; scope: FileScope } }): Promise<McpServerEntryRead> {
  const { scope, name, project } = options;
  if (scope === "project" && !project) throw new Error("a project entry needs the project");
  const { info, text } = scope === "global" || !project ? await readGlobalMcpFile(options.agentDir) : await readProjectMcpFile(project.cwd, project.scope);
  const entries = text === undefined ? [] : parseMcpConfigText(info, text);
  const problem = info.problems.find((p) => p.reason !== "auto-enable-codemode-invalid");
  if (problem && problem.reason !== "auto-enable-codemode-invalid") return { ok: false, reason: problem.reason, error: problem.error, path: info.path };
  const found = entries.find(([entryName]) => entryName === name);
  if (!found) return { ok: false, reason: "server-missing", error: `${info.path} does not define MCP server "${name}"`, path: info.path };
  return { ok: true, value: found[1], sourcePath: info.path };
}

/** What a project's `.pi/mcp.json` declares, for the trust dialog: read as GET /api/mcp reads it, trusted or not. */
export async function readProjectMcpListing(agentDir: string, cwd: string, scope: FileScope, decisionTrusts: boolean): Promise<{ mcpFile: McpConfigFileInfo; mcpServers: McpServerInfo[] }> {
  const { files, described } = await describeConfigs({ agentDir, project: { cwd, scope }, projectUntrusted: !decisionTrusts });
  const mcpFile = files.find((f) => f.scope === "project");
  if (!mcpFile) throw new Error("the project file was not read");
  return { mcpFile, mcpServers: described.filter((d) => d.info.scope === "project").map((d) => d.info) };
}
