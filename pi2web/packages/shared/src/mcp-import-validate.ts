import type { McpExposure } from "./mcp-types.ts";
import { isRecord } from "./is-record.ts";
import { SERVER_NAME } from "./mcp-import-names.ts";

// A port of the SDK's `validateMcpServerConfig` with typed codes, and the
// exposure names it accepts.

export const MCP_EXPOSURES: readonly McpExposure[] = ["codemode", "deferred", "direct", "hidden"];
/** Old exposure names pi still accepts, and the exposure each now means (SDK `resolveExposureAlias()`). */
const MCP_EXPOSURE_ALIASES: Readonly<Record<string, McpExposure>> = { "codemode-deferred": "codemode" };
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export function isMcpExposure(value: unknown): value is McpExposure {
  return typeof value === "string" && (MCP_EXPOSURES as readonly string[]).includes(value);
}

/** The exposure `value` names, an alias read as what it now means; undefined for anything else. */
export function resolveMcpExposure(value: unknown): McpExposure | undefined {
  if (isMcpExposure(value)) return value;
  return typeof value === "string" && Object.hasOwn(MCP_EXPOSURE_ALIASES, value) ? MCP_EXPOSURE_ALIASES[value] : undefined;
}

/** SDK `validateOAuth`'s rule for `oauth.authServerMetadataUrl`: https, or http on a loopback host. */
function isMetadataUrl(value: unknown): boolean {
  const url = typeof value === "string" ? parseUrl(value) : undefined;
  return url !== undefined && (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname)));
}

function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** SDK `isLoopbackRedirectUri`. */
export function isLoopbackRedirectUri(value: string): boolean {
  const url = parseUrl(value);
  return url !== undefined && url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname) && url.search === "" && url.hash === "";
}

function isStringRecord(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

/** SDK `validateOAuth`: why `oauth` would be refused, as a problem code. */
function oauthValidationProblem(oauth: unknown): { problem: string; [key: string]: string } | undefined {
  if (oauth === undefined) return undefined;
  if (!isRecord(oauth)) return { problem: "oauth" };
  if (oauth.clientId !== undefined && typeof oauth.clientId !== "string") return { problem: "oauth-client-id" };
  if (oauth.clientSecret !== undefined && typeof oauth.clientSecret !== "string") return { problem: "oauth-client-secret" };
  const port = oauth.callbackPort;
  if (port !== undefined && (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)) {
    return { problem: "callback-port", value: String(port) };
  }
  if (oauth.callbackUrl !== undefined) {
    if (typeof oauth.callbackUrl !== "string" || !isLoopbackRedirectUri(oauth.callbackUrl)) {
      return { problem: "callback-url", value: String(oauth.callbackUrl) };
    }
    const urlPort = new URL(oauth.callbackUrl).port;
    if (urlPort && port !== undefined && Number(urlPort) !== port) return { problem: "callback-port-mismatch", value: urlPort };
  }
  if (oauth.scope !== undefined && typeof oauth.scope !== "string") return { problem: "oauth-scope" };
  if (oauth.clientName !== undefined && (typeof oauth.clientName !== "string" || !oauth.clientName.trim())) {
    return { problem: "oauth-client-name" };
  }
  if (oauth.clientRegistration !== undefined && oauth.clientRegistration !== "auto" && oauth.clientRegistration !== "dcr") {
    if (oauth.clientRegistration !== "cimd") return { problem: "oauth-client-registration", value: String(oauth.clientRegistration) };
    if (oauth.clientId !== undefined || oauth.clientName !== undefined) return { problem: "oauth-client-registration-client" };
    // pi's Client ID Metadata Document lists only the default callback path, on localhost or 127.0.0.1.
    const callback = typeof oauth.callbackUrl === "string" ? parseUrl(oauth.callbackUrl) : undefined;
    if (callback && (callback.hostname === "[::1]" || callback.pathname !== "/callback")) {
      return { problem: "oauth-client-registration-callback" };
    }
  }
  if (oauth.authServerMetadataUrl !== undefined && !isMetadataUrl(oauth.authServerMetadataUrl)) {
    return { problem: "auth-server-metadata-url", value: String(oauth.authServerMetadataUrl) };
  }
  return undefined;
}

/** Why `validateMcpServerConfig(name, config)` would refuse the config, as a `invalid-config` problem code. */
export function validationProblem(name: string, config: unknown): { problem: string; [key: string]: string } | undefined {
  if (!SERVER_NAME.test(name)) return { problem: "name", name };
  if (!isRecord(config)) return { problem: "not-an-object" };
  const { type, exposure, enabled, timeout, toolExposure, description } = config;
  if (exposure !== undefined && !resolveMcpExposure(exposure)) return { problem: "exposure", value: String(exposure) };
  if (toolExposure !== undefined) {
    if (!isRecord(toolExposure)) return { problem: "tool-exposure" };
    for (const [tool, value] of Object.entries(toolExposure)) {
      if (!resolveMcpExposure(value)) return { problem: "tool-exposure", tool };
    }
  }
  if (enabled !== undefined && typeof enabled !== "boolean") return { problem: "enabled" };
  if (description !== undefined && typeof description !== "string") return { problem: "description" };
  if (timeout !== undefined && (typeof timeout !== "number" || !(timeout > 0))) return { problem: "timeout", value: String(timeout) };
  if (type === "sse") return { problem: "sse" };
  if (typeof config.url === "string" && (type === undefined || type === "http" || type === "streamable-http")) {
    const url = parseUrl(config.url);
    if (!url || !/^https?:$/.test(url.protocol)) return { problem: "url", url: config.url };
    if (config.headers !== undefined && !isStringRecord(config.headers)) return { problem: "headers" };
    const oauthProblem = oauthValidationProblem(config.oauth);
    if (oauthProblem) return oauthProblem;
    const auth = config.auth;
    if (auth !== undefined) {
      if (!isRecord(auth) || typeof auth.provider !== "string" || !auth.provider) return { problem: "auth" };
      if (url.protocol !== "https:" && !LOOPBACK_HOSTS.includes(url.hostname)) return { problem: "auth-url" };
    }
    return undefined;
  }
  if (typeof config.command === "string" && (type === undefined || type === "stdio")) {
    if (config.args !== undefined && !(Array.isArray(config.args) && config.args.every((arg) => typeof arg === "string"))) {
      return { problem: "args" };
    }
    if (config.env !== undefined && !isStringRecord(config.env)) return { problem: "env" };
    if (config.cwd !== undefined && typeof config.cwd !== "string") return { problem: "cwd" };
    return undefined;
  }
  return { problem: "no-command-or-url" };
}
