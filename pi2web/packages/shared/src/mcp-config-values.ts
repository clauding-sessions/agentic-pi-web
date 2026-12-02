import type { McpConfigFieldRef } from "./mcp-api-types.ts";
import { isRecord } from "./is-record.ts";

// Which values of an `mcp.json` entry pi resolves before it connects, and the
// rule over them for Pi2Web's password variable. The add pane
// (`components/mcp-add-helpers.ts`) previews and pre-blocks with the same walk
// the server's reader and routes use, so a change to which fields pi resolves
// is made once.

export const WEB_PASSWORD_VARIABLE = "P2W_PASSWORD";

export interface McpResolvedConfigValue extends McpConfigFieldRef {
  value: string;
}

/** The SDK's value parsers `findWebPasswordField()` needs; the browser passes its port of them. */
export interface McpConfigValueParsers {
  isCommandConfigValue(value: string): boolean;
  getConfigValueEnvVarNames(value: string): string[];
}

function stringEntries(value: unknown): [string, string][] {
  return isRecord(value)
    ? Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    : [];
}

/**
 * The values pi resolves in this process before it connects: `${NAME}`,
 * `$NAME`, `!command`. The SDK's transport resolves a stdio entry's `env`, and
 * an HTTP entry's headers and `oauth.clientSecret`, telling them apart by
 * whether `url` is present. Anything else is used as written. Accepts an
 * entry the SDK has not validated: values that are not strings are skipped.
 */
export function resolvedConfigValues(config: unknown): McpResolvedConfigValue[] {
  if (!isRecord(config)) return [];
  if (!("url" in config)) {
    return stringEntries(config.env).map(([name, value]) => ({ kind: "env", name, value }));
  }
  const values: McpResolvedConfigValue[] = stringEntries(config.headers).map(([name, value]) => ({
    kind: "header",
    name,
    value,
  }));
  const clientSecret = isRecord(config.oauth) ? config.oauth.clientSecret : undefined;
  if (typeof clientSecret === "string") values.push({ kind: "oauth-client-secret", value: clientSecret });
  return values;
}

/**
 * The value of `config` that references `P2W_PASSWORD`, or undefined. Pi2Web
 * starts pi without it, but the pi CLI reads the same file wherever it runs
 * and would send the password where the variable is set. Names
 * compare case-insensitively, as Windows resolves them. A `!command` can read
 * the variable without a `$` reference, so any mention counts; the SDK still
 * runs it with this process's whole environment.
 */
export function findWebPasswordField(config: unknown, parsers: McpConfigValueParsers): McpConfigFieldRef | undefined {
  for (const { value, ...field } of resolvedConfigValues(config)) {
    const references = parsers.isCommandConfigValue(value)
      ? value.toUpperCase().includes(WEB_PASSWORD_VARIABLE)
      : parsers.getConfigValueEnvVarNames(value).some((name) => name.toUpperCase() === WEB_PASSWORD_VARIABLE);
    if (references) return field;
  }
  return undefined;
}
