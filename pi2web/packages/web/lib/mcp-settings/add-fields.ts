// The add pane's fields: where each value is stored, which take a variable, its suggested name and the secret paths.

import { fillMcpImportFields, type McpImportFieldValue } from "@pi2web/shared/mcp-import-fill";
import { isResolvedPath, pathLabel } from "@pi2web/shared/mcp-import-values";
import type { McpImportField, McpImportServer } from "@pi2web/shared/mcp-import-types";
import { WEB_PASSWORD_VARIABLE } from "@pi2web/shared/mcp-config-values";
import { revealHiddenCharacters } from "@/lib/mcp-settings/mcp-server-display";
import type { McpAddDraft } from "./add-draft";

/**
 * The values a field is part of, as they will be stored: the paste's fixed
 * text with `slot` where this field goes (`Bearer ‹your value›`, or
 * `Bearer ${GH_TOKEN}` for a variable) and `‹label›` where another field goes.
 * Undefined when the field makes up every value whole, unless `whole` is set:
 * the line would only repeat the box. It is what tells whether to type the
 * token or `Bearer` and the token.
 */
export function mcpFieldStoredAs(field: McpImportField, fields: readonly McpImportField[], slot: string, whole = false): string | undefined {
  if (!whole && field.targets.every(({ parts }) => parts.length === 1)) return undefined;
  const values = field.targets.map(({ parts }) => parts.map((part) => {
    if (typeof part === "string") return revealHiddenCharacters(part);
    if (part.field === field.id) return slot;
    return `‹${revealHiddenCharacters(fields.find(({ id }) => id === part.field)?.label ?? part.field)}›`;
  }).join(""));
  return [...new Set(values)].join(", ");
}

/** The header a blank optional field leaves out, when it fills exactly one. */
export function mcpFieldOptionalHeader(field: McpImportField): string | undefined {
  const names = new Set(field.targets.map(({ path }) => (path[0] === "headers" ? path[1] : undefined)));
  return names.size === 1 ? [...names][0] : undefined;
}

/** Whether a field may be answered with a host variable: only where pi resolves every value it fills (env, headers, `oauth.clientSecret`). */
export function mcpFieldTakesVariable(field: McpImportField): boolean {
  return field.kind !== "select" && field.targets.every((target) => isResolvedPath(target.path) && target.encoding === undefined);
}

/** The values the request sends: a host variable where the user chose one, else the text typed. */
export function mcpAddFieldValues(server: McpImportServer, draft: Pick<McpAddDraft, "values" | "references">): Record<string, McpImportFieldValue> {
  const values: Record<string, McpImportFieldValue> = {};
  for (const field of server.fields) {
    const reference = draft.references[field.id];
    if (reference !== undefined && mcpFieldTakesVariable(field)) values[field.id] = { reference };
    else if (draft.values[field.id] !== undefined) values[field.id] = draft.values[field.id];
  }
  return values;
}

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Words as one variable name (`my-server`, `Api-Key` → `MY_SERVER_API_KEY`), or undefined when they make none. */
function variableNameOf(...words: string[]): string | undefined {
  const name = words
    .map((word) => word.replace(/[^A-Za-z0-9]+/g, "_"))
    .join("_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .toUpperCase();
  return VARIABLE_NAME.test(name) ? name : undefined;
}

/** A header whose value is a credential as a whole, so its variable is the server's token. */
const AUTHORIZATION_HEADER = /^(?:proxy-)?authorization$/i;

/**
 * The host variable the add pane offers for a value pi resolves, by its place
 * (a `secretPaths` label): an env value reads the variable of its own name,
 * as pi passes `GITHUB_TOKEN` on; a header or the OAuth client secret a name
 * made from the server's (`docs` with `Authorization` → `DOCS_TOKEN`,
 * `X-Api-Key` → `DOCS_API_KEY`, `DOCS_CLIENT_SECRET`). Only a valid variable
 * name, or undefined, so the box it fills never opens on a refusal; never
 * P2W_PASSWORD, which Add refuses.
 */
export function mcpSuggestedVariableName(label: string, serverName: string): string | undefined {
  const name = suggestedVariableName(label, serverName);
  return name === WEB_PASSWORD_VARIABLE ? undefined : name;
}

function suggestedVariableName(label: string, serverName: string): string | undefined {
  if (label.startsWith("env.")) {
    const key = label.slice("env.".length);
    return VARIABLE_NAME.test(key) ? key : variableNameOf(key);
  }
  const named = (...words: string[]) => variableNameOf(serverName, ...words) ?? variableNameOf(...words);
  if (label.startsWith("headers.")) {
    const header = label.slice("headers.".length);
    return AUTHORIZATION_HEADER.test(header) ? named("TOKEN") : named(header.replace(/^x-/i, ""));
  }
  if (label === "oauth.clientSecret") return named("CLIENT_SECRET");
  return undefined;
}

/** The host variable offered for a field answered with one: by the place its value goes (`mcpSuggestedVariableName()`). */
export function mcpFieldSuggestedVariableName(field: McpImportField, serverName: string): string | undefined {
  const target = field.targets[0];
  return target ? mcpSuggestedVariableName(pathLabel(target.path), serverName) : undefined;
}

/**
 * Where the server would hold a literal secret once its fields are answered:
 * the paste's own literal secrets not read from a variable, and every
 * required password field not answered with a host variable, typed yet or
 * not. An optional field counts only once something is typed into it, since
 * left blank its value is left out. The route decides `secret-global-only`
 * from the same fill, so a Project option offered here is not refused there.
 */
export function mcpAddSecretPaths(
  server: McpImportServer,
  values: Readonly<Record<string, McpImportFieldValue>>,
  secretReferences: Readonly<Record<string, string>> = {},
): string[] {
  const assumed: Record<string, McpImportFieldValue | undefined> = {};
  for (const field of server.fields) {
    const given = values[field.id];
    // A variable still being named is a variable all the same: never a secret in the file.
    if (typeof given === "object") assumed[field.id] = VARIABLE_NAME.test(given.reference.trim()) ? given : { reference: "VALUE" };
    else if (given !== undefined && given.trim() !== "") assumed[field.id] = given;
    else if (field.defaultValue !== undefined) assumed[field.id] = field.defaultValue;
    else if (field.optional) assumed[field.id] = undefined;
    else assumed[field.id] = field.kind === "select" ? field.options?.[0] ?? "x" : "x";
  }
  const references = Object.fromEntries(Object.entries(secretReferences).map(([label, name]) => [label, VARIABLE_NAME.test(name.trim()) ? name : "VALUE"]));
  const filled = fillMcpImportFields(server, assumed, references);
  return filled.ok ? filled.secretPaths : [];
}

/** Whether a secret's place (a `secretPaths` label) is a value pi resolves, so the secret can be read from a variable there instead. */
export function mcpSecretPathTakesVariable(label: string): boolean {
  return label.startsWith("env.") || label.startsWith("headers.") || label === "oauth.clientSecret";
}
