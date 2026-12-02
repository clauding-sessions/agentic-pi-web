// pi's checks of one `mcpServers` entry and of the values it resolves, ported
// from pi-coding-agent 1.7.0 (`core/mcp-servers.js`, pi-mcp's `config.js`,
// `core/resolve-config-value.js`; MIT). Settings › MCP lists an entry as pi
// would load it without running pi; `mcp-validate.integration.test.ts` checks
// these rules against the real pi (`pi mcp list --json`).
import type { McpExposure, McpServerConfig } from "@pi2web/shared/mcp-types";
import { isRecord } from "@pi2web/shared/is-record";

const SERVER_NAME = /^[A-Za-z0-9_-]+$/;
export const MCP_EXPOSURES: readonly McpExposure[] = ["codemode", "deferred", "direct", "hidden"];
const EXPOSURE_ALIASES: Record<string, McpExposure> = { "codemode-deferred": "codemode" };
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export const isMcpExposure = (value: unknown): value is McpExposure => typeof value === "string" && (MCP_EXPOSURES as readonly string[]).includes(value);

/** pi's namespace for a server's tools: `-` and `_` count as the same name. */
export const mcpNamespace = (name: string): string => `mcp__${name.replace(/-/g, "_")}`;

/** An entry without `command`, `url` or `type`: in a project file it overrides the global server of its name. */
export const isMcpOverrideEntry = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && value.command === undefined && value.url === undefined && value.type === undefined;

const isStringRecord = (value: unknown): boolean => isRecord(value) && Object.values(value).every((v) => typeof v === "string");

function resolveAliases(value: Record<string, unknown>): Record<string, unknown> {
  const alias = (v: unknown) => (typeof v === "string" ? (EXPOSURE_ALIASES[v] ?? v) : v);
  const resolved = { ...value };
  if (value.exposure !== undefined) resolved.exposure = alias(value.exposure);
  if (isRecord(value.toolExposure)) resolved.toolExposure = Object.fromEntries(Object.entries(value.toolExposure).map(([tool, v]) => [tool, alias(v)]));
  return resolved;
}

function baseFieldsError(entry: Record<string, unknown>): string | undefined {
  const { enabled, timeout, description } = entry;
  if (enabled !== undefined && typeof enabled !== "boolean") return "enabled must be a boolean";
  if (description !== undefined && typeof description !== "string") return "description must be a string";
  if (timeout !== undefined && (typeof timeout !== "number" || !(timeout > 0))) return "timeout must be a positive number of seconds";
  return undefined;
}

function isLoopbackRedirectUri(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname) && url.search === "" && url.hash === "";
}

function oauthError(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return "oauth must be an object";
  if (value.clientId !== undefined && typeof value.clientId !== "string") return "oauth.clientId must be a string";
  if (value.clientSecret !== undefined && typeof value.clientSecret !== "string") return "oauth.clientSecret must be a string";
  const port = value.callbackPort;
  if (port !== undefined && (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)) return "oauth.callbackPort must be a port number";
  if (value.callbackUrl !== undefined) {
    if (typeof value.callbackUrl !== "string" || !isLoopbackRedirectUri(value.callbackUrl)) {
      return "oauth.callbackUrl must be an http URI on localhost, 127.0.0.1, or [::1] without query or fragment";
    }
    const urlPort = new URL(value.callbackUrl).port;
    if (urlPort && port !== undefined && Number(urlPort) !== port) return "oauth.callbackUrl and oauth.callbackPort name different ports";
  }
  if (value.scope !== undefined && typeof value.scope !== "string") return "oauth.scope must be a string";
  if (value.clientName !== undefined && (typeof value.clientName !== "string" || !value.clientName.trim())) return "oauth.clientName must be a non-empty string";
  const registration = value.clientRegistration;
  if (registration !== undefined && registration !== "auto" && registration !== "dcr") {
    if (registration !== "cimd") return 'oauth.clientRegistration must be "auto", "dcr", or "cimd"';
    if (value.clientId !== undefined || value.clientName !== undefined) return 'oauth.clientRegistration "cimd" cannot be combined with oauth.clientId or oauth.clientName';
    // pi's Client ID Metadata Documents list `/callback` on localhost and 127.0.0.1.
    const callback = typeof value.callbackUrl === "string" ? new URL(value.callbackUrl) : undefined;
    if (callback && (callback.hostname === "[::1]" || callback.pathname !== "/callback")) {
      return 'oauth.clientRegistration "cimd" requires oauth.callbackUrl on localhost or 127.0.0.1 with path /callback';
    }
  }
  const metadataUrl = value.authServerMetadataUrl;
  if (metadataUrl !== undefined) {
    const url = typeof metadataUrl === "string" && URL.canParse(metadataUrl) ? new URL(metadataUrl) : undefined;
    if (!url || !(url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname)))) {
      return "oauth.authServerMetadataUrl must be an https URL, or http on localhost, 127.0.0.1, or [::1]";
    }
  }
  return undefined;
}

function exposuresError(entry: Record<string, unknown>): string | undefined {
  const list = MCP_EXPOSURES.map((v) => `"${v}"`).join(", ");
  if (entry.exposure !== undefined && !isMcpExposure(entry.exposure)) return `exposure must be one of ${list}`;
  if (entry.toolExposure !== undefined) {
    if (!isRecord(entry.toolExposure)) return "toolExposure must map tool names to exposures";
    for (const [tool, v] of Object.entries(entry.toolExposure)) if (!isMcpExposure(v)) return `toolExposure "${tool}" must be one of ${list}`;
  }
  return undefined;
}

function authError(auth: unknown, url: string): string | undefined {
  if (auth === undefined) return undefined;
  if (!isRecord(auth) || typeof auth.provider !== "string" || !auth.provider) return "auth.provider must be a provider name";
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && !LOOPBACK_HOSTS.includes(parsed.hostname)) return "auth requires an https URL, or http on localhost, 127.0.0.1, or [::1]";
  return undefined;
}

/** pi's `validateMcpServerConfig()`: the entry with exposure aliases resolved, or why pi refuses it. */
export function validateMcpServerConfig(name: string, raw: unknown): McpServerConfig | string {
  if (!SERVER_NAME.test(name)) return `invalid server name "${name}" (use letters, digits, "_" and "-")`;
  if (!isRecord(raw)) return `server "${name}" must be an object`;
  const entry = resolveAliases(raw);
  const failed = (error: string | undefined) => (error ? `server "${name}": ${error}` : undefined);
  const base = failed(baseFieldsError(entry));
  if (base) return base;
  const { type, url, command } = entry;
  if (type === "sse") return `server "${name}": legacy SSE transport is not supported; use the streamable HTTP URL`;
  if (typeof url === "string" && (type === undefined || type === "http" || type === "streamable-http")) {
    const error = !URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)
      ? "url must be an http or https URL"
      : entry.headers !== undefined && !isStringRecord(entry.headers)
        ? "headers must map names to strings"
        : oauthError(entry.oauth) ?? exposuresError(entry) ?? authError(entry.auth, url);
    return failed(error) ?? (entry as unknown as McpServerConfig);
  }
  if (typeof command === "string" && (type === undefined || type === "stdio")) {
    const { args, env, cwd } = entry;
    const error = args !== undefined && !(Array.isArray(args) && args.every((a) => typeof a === "string"))
      ? "args must be an array of strings"
      : env !== undefined && !isStringRecord(env)
        ? "env must map names to strings"
        : cwd !== undefined && typeof cwd !== "string"
          ? "cwd must be a string"
          : exposuresError(entry);
    return failed(error) ?? (entry as unknown as McpServerConfig);
  }
  return `server "${name}" needs either "command" (stdio) or "url" (streamable HTTP)`;
}

const toolPattern = (pattern: string) => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

/** One tool's exposure: its `toolExposure` entry (exact name first, then the first matching pattern), else the server's. */
export function mcpToolExposure(config: { exposure?: McpExposure; toolExposure?: Record<string, McpExposure> }, tool: string): McpExposure {
  const overrides = config.toolExposure ?? {};
  const exact = overrides[tool];
  if (exact !== undefined) return exact;
  for (const [pattern, exposure] of Object.entries(overrides)) if (pattern.includes("*") && toolPattern(pattern).test(tool)) return exposure;
  return config.exposure ?? "codemode";
}

/** A value pi runs as a shell command. */
export const isCommandConfigValue = (value: string): boolean => value.startsWith("!");

/** The variables a value that is not a `!command` reads: `${NAME}` and `$NAME`, `$$` and `$!` escaping. */
export function configValueVariableNames(value: string): string[] {
  if (isCommandConfigValue(value)) return [];
  const names: string[] = [];
  for (const [, braced, bare] of value.matchAll(/\$(?:[$!]|\{([^}]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g)) {
    const name = braced !== undefined ? (/^[A-Za-z_][A-Za-z0-9_]*$/.test(braced) ? braced : undefined) : bare;
    if (name !== undefined && !names.includes(name)) names.push(name);
  }
  return names;
}

export const VALUE_PARSERS = { isCommandConfigValue, getConfigValueEnvVarNames: configValueVariableNames };
