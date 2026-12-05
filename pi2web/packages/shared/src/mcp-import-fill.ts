import type { McpServerConfig } from "./mcp-types.ts";
import { escapeConfigValue, isResolvedPath, pathKey, pathLabel } from "./mcp-import-values.ts";
import type { McpImportNote, McpImportPath, McpImportServer } from "./mcp-import-types.ts";
import { AUTHORIZATION_SCHEME } from "./mcp-secrets.ts";
import { literalSecretFields } from "./mcp-literal-secrets.ts";
import { maskArgs } from "./mcp-secret-mask.ts";

// Filling in an imported server's fields (fillMcpImportFields): each value
// the user gave written at its paths, a secret optionally stored as a
// `${NAME}` reference, and the literal secrets the result still holds.

/**
 * What the user gives a field: the text itself, or the name of an environment
 * variable on the Pi Web host, stored as a `${NAME}` reference instead of the
 * secret (only in a value pi resolves: an env value, a header value,
 * `oauth.clientSecret`).
 */
export type McpImportFieldValue = string | { reference: string };

export type McpImportFillResult =
  | { ok: true; config: McpServerConfig; secretPaths: string[] }
  | { ok: false; notes: McpImportNote[] };

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

type FilledValue = { text: string } | { reference: string };

function encodeFieldValue(value: FilledValue, path: McpImportPath, first: boolean, encoding: "uri-component" | undefined): string {
  if ("reference" in value) return `\${${value.reference}}`;
  if (encoding === "uri-component") return encodeURIComponent(value.text);
  if (!isResolvedPath(path)) return value.text;
  return escapeConfigValue(value.text, { atStart: first });
}

function setPath(config: Record<string, unknown>, path: McpImportPath, value: string | undefined): void {
  const [key, sub] = path;
  if (key === "command" || key === "url" || key === "cwd") {
    if (value !== undefined) config[key] = value;
    return;
  }
  if (key === "args") {
    (config.args as string[])[sub as number] = value ?? "";
    return;
  }
  const record = { ...((config[key] as Record<string, unknown> | undefined) ?? {}) };
  if (value === undefined) Reflect.deleteProperty(record, sub as string);
  else record[sub as string] = value;
  if (Object.keys(record).length === 0) Reflect.deleteProperty(config, key);
  else config[key] = record;
}

function readPath(config: Record<string, unknown>, path: McpImportPath): unknown {
  const [key, sub] = path;
  const value = config[key];
  if (sub === undefined || typeof value !== "object" || value === null) return sub === undefined ? value : undefined;
  return (value as Record<string | number, unknown>)[sub];
}

/** The literal secrets of a server that no field fills, in a value pi resolves: these may become a `${NAME}` reference. */
function referenceableSecretPaths(server: McpImportServer): McpImportPath[] {
  const withFields = fieldPaths(server);
  return findLiteralSecretPaths(server.config).filter((path) => isResolvedPath(path) && !withFields.has(pathKey(path)));
}

/**
 * The paste's own literal secrets that may be stored as a `${NAME}` reference
 * instead (ADR 0006, "Secrets typed in the panel"), by label
 * (`env.API_KEY`, `headers.Authorization`, `oauth.clientSecret`): those in a
 * value pi resolves that no field fills. A secret in the URL, the command or
 * its arguments cannot be, since pi reads no variable there; a field's value
 * takes a reference through the field.
 */
export function referenceableLiteralSecrets(server: McpImportServer): string[] {
  return referenceableSecretPaths(server).map(pathLabel);
}

/**
 * Why a variable name given for a reference is refused: `missing` while
 * nothing is typed yet (the box was just shown), `name` for text that is not
 * a variable name, or anything that is not text.
 */
function referenceNameProblem(given: unknown): "missing" | "name" {
  return typeof given === "string" && given.trim() === "" ? "missing" : "name";
}

/**
 * The server's config with the user's values filled in. Values typed into a
 * field pi resolves are escaped like any literal, so a password containing
 * `$` or starting with `!` is stored as typed; a `{ reference }` is stored as
 * `${NAME}` instead. A blank optional field removes the value it belongs to.
 * `secretReferences` stores one of the paste's own literal secrets
 * (`referenceableLiteralSecrets()`, by label) as `${NAME}` instead of the
 * secret, after the authorization scheme of a header value (`Bearer
 * ${NAME}`). `secretPaths` lists every literal secret in the result (typed
 * password fields included, references not), which keeps the entry global.
 */
export function fillMcpImportFields(
  server: McpImportServer,
  values: Readonly<Record<string, McpImportFieldValue | undefined>>,
  secretReferences: Readonly<Record<string, string>> = {},
): McpImportFillResult {
  const config = JSON.parse(JSON.stringify(server.config)) as Record<string, unknown>;
  const filled = new Map<string, FilledValue | undefined>();
  const notes: McpImportNote[] = [];
  const referenceable = new Map(referenceableSecretPaths(server).map((path) => [pathLabel(path), path]));
  const stored: [McpImportPath, string][] = [];
  for (const [label, given] of Object.entries(secretReferences)) {
    const name = typeof given === "string" ? given.trim() : "";
    const path = referenceable.get(label);
    if (!path) notes.push({ code: "field-reference-invalid", params: { field: label, problem: "target" } });
    else if (!ENV_NAME.test(name)) notes.push({ code: "field-reference-invalid", params: { field: label, problem: referenceNameProblem(given) } });
    else stored.push([path, name]);
  }
  for (const field of server.fields) {
    const given: unknown = values[field.id];
    if (typeof given === "object" && given !== null) {
      const reference = (given as { reference?: unknown }).reference;
      const name = typeof reference === "string" ? reference.trim() : "";
      if (!ENV_NAME.test(name)) {
        notes.push({ code: "field-reference-invalid", params: { field: field.id, problem: referenceNameProblem(reference) } });
      } else if (field.kind === "select" || !field.targets.every((target) => isResolvedPath(target.path) && target.encoding === undefined)) {
        // pi substitutes nothing in command, args, url or cwd.
        notes.push({ code: "field-reference-invalid", params: { field: field.id, problem: "target" } });
      } else {
        filled.set(field.id, { reference: name });
      }
      continue;
    }
    const value = (typeof given === "string" ? given : field.defaultValue ?? "").trim();
    if (value === "") {
      if (field.optional) filled.set(field.id, undefined);
      else notes.push({ code: "field-required", params: { field: field.id } });
    } else if (field.kind === "select" && field.options && !field.options.includes(value)) {
      notes.push({ code: "field-invalid-option", params: { field: field.id } });
    } else {
      filled.set(field.id, { text: value });
    }
  }
  if (notes.length > 0) return { ok: false, notes };

  const secretPaths = new Set<string>();
  const done = new Set<string>();
  for (const field of server.fields) {
    for (const target of field.targets) {
      const value = filled.get(field.id);
      if (field.kind === "password" && value !== undefined && "text" in value) secretPaths.add(pathLabel(target.path));
      const key = pathKey(target.path);
      if (done.has(key)) continue;
      done.add(key);
      const blank = target.parts.some((part) => typeof part !== "string" && filled.get(part.field) === undefined);
      if (blank) {
        setPath(config, target.path, undefined);
        continue;
      }
      let output = "";
      for (const part of target.parts) {
        const value = typeof part === "string" ? undefined : filled.get(part.field);
        output += typeof part === "string" ? part : value ? encodeFieldValue(value, target.path, output === "", target.encoding) : "";
      }
      setPath(config, target.path, output);
    }
  }
  for (const [path, name] of stored) {
    const current = readPath(config, path);
    const scheme = path[0] === "headers" && typeof current === "string" ? current.match(AUTHORIZATION_SCHEME)?.[0] ?? "" : "";
    setPath(config, path, `${scheme}\${${name}}`);
  }
  const result = config as unknown as McpServerConfig;
  for (const path of findLiteralSecretPaths(result)) secretPaths.add(pathLabel(path));
  return { ok: true, config: result, secretPaths: [...secretPaths] };
}

const PATH_ORDER = ["command", "args", "env", "cwd", "url", "headers", "oauth"];

/**
 * Where a config holds a credential as literal text rather than a `${NAME}`
 * reference or a `!command`, by the rules of `lib/mcp-secrets.ts`
 * (`literalSecretFields`), which the Settings panel also masks by: secret-named
 * or secret-looking env and header values, a literal `oauth.clientSecret`,
 * credentials in the URL (userinfo, query, a token in the path) and in the
 * command or its arguments (`--token X`, `-e TOKEN=x`, `--header
 * "Authorization: Bearer …"`, a connection URL with a password). Such an
 * entry is saved globally only.
 */
export function findLiteralSecretPaths(config: McpServerConfig): McpImportPath[] {
  const paths: McpImportPath[] = [];
  for (const field of literalSecretFields(config)) {
    switch (field.kind) {
      case "env":
        paths.push(["env", field.name]);
        break;
      case "header":
        paths.push(["headers", field.name]);
        break;
      case "oauth-client-secret":
        paths.push(["oauth", "clientSecret"]);
        break;
      case "url":
        paths.push(["url"]);
        break;
      case "command":
        paths.push(["command"]);
        break;
      case "args": {
        const args = "args" in config && Array.isArray(config.args) ? config.args.map((arg) => (typeof arg === "string" ? arg : "")) : [];
        maskArgs(args).args.forEach((masked, index) => {
          if (masked !== args[index]) paths.push(["args", index]);
        });
        break;
      }
    }
  }
  return paths.sort((a, b) => PATH_ORDER.indexOf(a[0]) - PATH_ORDER.indexOf(b[0]));
}

export function fieldPaths(server: McpImportServer): Set<string> {
  return new Set(server.fields.flatMap((field) => field.targets.map((target) => pathKey(target.path))));
}
