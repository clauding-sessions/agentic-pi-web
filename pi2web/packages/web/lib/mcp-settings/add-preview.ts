// The add pane's preview: the server entry a paste becomes, secrets masked.

import type { McpExposure } from "@pi2web/shared/mcp-types";
import type { McpConfigFieldRef, McpVariableReference } from "@pi2web/shared/mcp-api-types";
import { configValueEnvVarNames, isCommandConfigValue } from "@pi2web/shared/mcp-import-values";
import type { McpImportFieldValue, McpImportFillResult } from "@pi2web/shared/mcp-import-fill";
import type { McpImportFormat, McpImportServer } from "@pi2web/shared/mcp-import-types";
import { type McpResolvedConfigValue, resolvedConfigValues } from "@pi2web/shared/mcp-config-values";
import { SECRET_MASK } from "@pi2web/shared/mcp-secrets";
import { formatMcpCommandLine, revealHiddenCharacters } from "@/lib/mcp-settings/mcp-server-display";

export interface McpAddPreview {
  source: McpImportFormat;
  transport: "stdio" | "http";
  /** The command line or URL as it would be written, with only the values typed into password fields masked. */
  target: string;
  cwd?: string;
  envNames: string[];
  headerNames: string[];
  /** Values that run a shell command on every connection. */
  commandFields: McpConfigFieldRef[];
  /** Values that read variables of the host, by field. */
  variableReferences: McpVariableReference[];
  exposure?: McpExposure;
  enabled: boolean;
  /** Fields are still unanswered, so the preview shows their placeholders. */
  unfilled: boolean;
  masked: boolean;
}

/** The forms a typed password takes inside a value: as typed, escaped, or percent-encoded in a URL. */
function passwordForms(server: McpImportServer, values: Readonly<Record<string, McpImportFieldValue>>): string[] {
  const forms = new Set<string>();
  for (const field of server.fields) {
    const value = values[field.id];
    if (field.kind !== "password" || typeof value !== "string" || value.trim() === "") continue;
    const text = value.trim();
    forms.add(text);
    forms.add(text.replace(/\$/g, "$$$$"));
    forms.add(encodeURIComponent(text));
  }
  return [...forms].filter((form) => form !== "").sort((a, b) => b.length - a.length);
}

function hideForms(text: string, forms: readonly string[]): { text: string; masked: boolean } {
  let result = text;
  for (const form of forms) result = result.split(form).join(SECRET_MASK);
  return { text: result, masked: result !== text };
}

/** The field a resolved value sits in, as the listing names it. */
function fieldOf({ kind, name }: McpResolvedConfigValue): McpConfigFieldRef {
  return name === undefined ? { kind } : { kind, name };
}

/**
 * What Add would write, for the user to read before pressing it: the command
 * line or URL, the working folder, env and header names (never their
 * values), the values that run a shell command, and the host variables it
 * reads. An install link hides all of this in base64, which is why the
 * automatic test after Add only ever follows this preview, and why the
 * command line and URL are shown as written: masking what looks like a secret
 * (any value after `--token`, a long hex package name) would let whoever
 * wrote the link choose what the user cannot read before it runs, and the
 * pasted text is in the page already. Only what the user typed into a
 * password field is masked.
 */
export function mcpAddPreview(server: McpImportServer, values: Readonly<Record<string, McpImportFieldValue>>, fill?: McpImportFillResult): McpAddPreview {
  const config = fill?.ok ? fill.config : server.config;
  const forms = fill?.ok ? passwordForms(server, values) : [];
  const enabled = config.enabled !== false;
  const base = {
    source: server.source,
    // The values the SDK resolves, by the walk the server-side reader and the transport use.
    commandFields: resolvedConfigValues(config).filter(({ value }) => isCommandConfigValue(value)).map(fieldOf),
    variableReferences: resolvedConfigValues(config)
      .map((resolved) => ({ ...fieldOf(resolved), variables: configValueEnvVarNames(resolved.value) }))
      .filter(({ variables }) => variables.length > 0),
    ...(config.exposure ? { exposure: config.exposure } : {}),
    enabled,
    unfilled: !fill?.ok && server.fields.length > 0,
  };
  if ("url" in config) {
    const hidden = hideForms(config.url, forms);
    return {
      ...base,
      transport: "http",
      target: revealHiddenCharacters(hidden.text),
      envNames: [],
      headerNames: Object.keys(config.headers ?? {}),
      masked: hidden.masked,
    };
  }
  const line = hideForms(formatMcpCommandLine(config.command, config.args ?? []), forms);
  return {
    ...base,
    transport: "stdio",
    target: line.text,
    ...(config.cwd !== undefined ? { cwd: revealHiddenCharacters(config.cwd) } : {}),
    envNames: Object.keys(config.env ?? {}),
    headerNames: [],
    masked: line.masked,
  };
}
