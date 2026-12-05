import type { McpServerConfig } from "./mcp-types.ts";
import { parseJsonc } from "./jsonc.ts";
import { readCommandLine } from "./mcp-import-cli.ts";
import { validationProblem } from "./mcp-import-validate.ts";
import { isValidServerName, nameFromCommand, nameFromUrl, sanitizeServerName, suggestFreeName } from "./mcp-import-names.ts";
import { finishDraft } from "./mcp-import-encode.ts";
import { configValueEnvVarNames, pathKey, pathLabel } from "./mcp-import-values.ts";
import type { McpImportNote, McpImportOptions, McpImportResult, McpImportServer } from "./mcp-import-types.ts";
import { readJsonServers } from "./mcp-import-json.ts";
import type { EntryOutcome } from "./mcp-import-entry.ts";
import { readLink } from "./mcp-import-links.ts";
import { errorMessage } from "./error-message.ts";
import { splitShellWords, type ShellWordsError } from "./shell-words.ts";
import { fieldPaths, findLiteralSecretPaths } from "./mcp-import-fill.ts";

/**
 * The paste box of Settings › MCP (ADR 0006): turns a URL, a command line,
 * `pi | claude | codex | gemini mcp add …`, Claude / Cursor / VS Code / Zed /
 * opencode JSON, or a Cursor or VS Code install link into pi `mcp.json`
 * entries. Pure, so the browser preview and the server's re-parse agree; the
 * server still validates the filled-in result with the SDK's
 * `validateMcpServerConfig` before writing.
 *
 * Safety rules every format follows:
 * - A fresh pi object is built from known keys only; every dropped key gets
 *   a note. The SDK validator returns whatever object it is given.
 * - Other clients store literal values. pi resolves `${NAME}`, `$NAME` and a
 *   leading `!command` in env values, header values and `oauth.clientSecret`,
 *   so literals there are escaped (`$` → `$$`, a leading `!` → `$!`); copied
 *   unchanged, a value starting with `!` would run as a shell command on the
 *   Pi Web host at every connection. command, args, url and cwd are used raw
 *   by the SDK and are never escaped. Only `pi mcp add` and the "this is a pi
 *   config" toggle keep values as written, and a `!command` is then noted.
 * - References are translated into pi's `${NAME}` (`${env:X}`, `{env:X}`,
 *   `%X%`, Gemini's `$X`) only in those resolved fields; anywhere else pi
 *   substitutes nothing, so a reference there becomes a field to fill in.
 * - Which values are literal secrets, and which fields are password fields,
 *   follows `lib/mcp-secrets.ts`, the helper the Settings panel masks with,
 *   so the preview, the server's project-scope refusal and the panel agree.
 * - A server name pi accepts is kept as written; an invalid one is
 *   sanitized. A derived name avoids `takenNames`; a name the source chose
 *   that is already taken is kept and noted (`name-taken`).
 * - Notes are `{ code, params }`, rendered by the panel through i18n.
 */

export * from "./mcp-import-draft.ts";
export * from "./mcp-import-encode.ts";
export * from "./mcp-import-fill.ts";
export * from "./mcp-import-names.ts";
export * from "./mcp-import-types.ts";
export * from "./mcp-import-validate.ts";
export * from "./mcp-import-values.ts";
export { decodeBase64Utf8 } from "./mcp-import-links.ts";

type ReadResult = { entries: EntryOutcome[]; notes: McpImportNote[] } | { error: McpImportNote };

const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g;

/** Strips what copying from a page adds: a code fence, a Markdown link around the address, `<…>`. */
function normalizePaste(text: string): string {
  let input = text.replace(INVISIBLE, "").replace(/\u00A0/g, " ").trim();
  const fenced = /```[^\n]*\n([\s\S]*?)(?:```|$)/.exec(input);
  if (fenced) input = (fenced[1] ?? "").trim();
  else if (/^`[^`\n]+`$/.test(input)) input = input.slice(1, -1).trim();
  // `[![Install](badge.svg)](https://…)`: the link is the last target.
  const markdownLink = input.startsWith("[") ? /\]\(([^()\s]+)\)\s*$/.exec(input) : null;
  if (markdownLink) input = markdownLink[1] ?? "";
  if (/^<\S+>$/.test(input)) input = input.slice(1, -1);
  return input;
}

function looksLikeJson(input: string): boolean {
  return input.startsWith("{") || input.startsWith("[") || /^"[^"\n]+"\s*:/.test(input);
}

/** `localhost:3000/mcp`: a loopback address typed without its scheme. */
const LOOPBACK_WITHOUT_SCHEME = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]\S*)?$/i;

/** One word with a scheme of two or more letters, so `C:\path` is not an address. */
function looksLikeLink(input: string): boolean {
  return !/\s/.test(input) && /^[A-Za-z][A-Za-z0-9+.-]+:/.test(input);
}

function readJsonPaste(input: string, rawPi: boolean): ReadResult {
  let value: unknown;
  try {
    value = parseJsonc(input);
  } catch (error) {
    // A fragment copied from inside `mcpServers`: `"github": { … },`.
    try {
      value = parseJsonc(`{${input.replace(/,\s*$/, "")}}`);
    } catch {
      return { error: { code: "invalid-json", params: { detail: errorMessage(error) } } };
    }
  }
  return readJsonServers(value, rawPi);
}

const SHELL_ERROR_NOTES: Record<ShellWordsError["code"], McpImportNote["code"]> = {
  "unterminated-quote": "shell-unterminated-quote",
  "shell-operator": "shell-operator",
  "command-substitution": "shell-command-substitution",
  "multiple-commands": "shell-multiple-commands",
  "shell-parameter": "shell-parameter",
  "unsupported-expansion": "shell-expansion",
};

function shellErrorNote(error: ShellWordsError): McpImportNote {
  const { code, ...params } = error;
  return Object.keys(params).length > 0
    ? { code: SHELL_ERROR_NOTES[code], params: params as Record<string, string> }
    : { code: SHELL_ERROR_NOTES[code] };
}

/** Undoes what documentation pages do to a command: a shell prompt, curly quotes, an em dash for `--`. */
function normalizeCommandLine(input: string): string {
  return input
    .replace(/^(?:\$|%|>|❯|PS [^\n>]*>)[ \t]+/, "")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/(^|\s)[\u2013\u2014](?=\S)/g, "$1--")
    .replace(/(^|\s)[\u2013\u2014](?=\s|$)/g, "$1--");
}

function readCommandLinePaste(input: string): ReadResult {
  const split = splitShellWords(normalizeCommandLine(input));
  if (!split.ok) return { error: shellErrorNote(split.error) };
  if (split.words.length === 0) return { error: { code: "empty-input" } };
  return readCommandLine(split.words);
}

/** A name for a server its source did not name. */
function deriveName(config: McpServerConfig): string {
  if ("url" in config) return nameFromUrl(config.url);
  const args = config.args ?? [];
  const bridged = args.some((arg) => /^mcp-remote(?:@|$)/.test(arg)) ? args.find((arg) => /^https?:\/\//i.test(arg)) : undefined;
  return (bridged && nameFromUrl(bridged)) || nameFromCommand(config.command, args);
}

/**
 * The config with addresses that still hold a field replaced by a stand-in,
 * so `https://<your-host>/mcp` is not refused before the user filled it in;
 * the filled-in config is validated again on the server.
 */
function withFilledPlaceholders(server: McpImportServer): McpServerConfig {
  const paths = fieldPaths(server);
  const config = JSON.parse(JSON.stringify(server.config)) as Record<string, unknown>;
  if (paths.has(pathKey(["url"]))) config.url = "https://placeholder.invalid/";
  const oauth = config.oauth as Record<string, unknown> | undefined;
  if (oauth && paths.has(pathKey(["oauth", "callbackUrl"]))) delete oauth.callbackUrl;
  return config as unknown as McpServerConfig;
}

/** Notes that depend on the finished config: literal secrets, header references to the host's environment. */
function noteFinishedConfig(server: McpImportServer): void {
  const withFields = fieldPaths(server);
  for (const path of findLiteralSecretPaths(server.config)) {
    if (!withFields.has(pathKey(path))) server.notes.push({ code: "literal-secret", params: { field: pathLabel(path) } });
  }
  const config = server.config;
  if ("url" in config) {
    // These values are sent to the server (or its authorization server), so a
    // reference reads the Pi Web host's environment out to a remote party.
    for (const [header, value] of Object.entries(config.headers ?? {})) {
      const names = configValueEnvVarNames(value);
      if (names.length > 0) server.notes.push({ code: "header-env-reference", params: { header, names: names.join(", ") } });
    }
    const secretNames = configValueEnvVarNames(config.oauth?.clientSecret ?? "");
    if (secretNames.length > 0) server.notes.push({ code: "client-secret-env-reference", params: { names: secretNames.join(", ") } });
  }
}

/**
 * Parses pasted text into pi MCP server entries. `ok: false` means nothing
 * could be imported; `ok: true` may still carry top-level notes about entries
 * that were skipped (each names its `server`). Never throws, whatever the
 * text: the server route re-runs it on the request body.
 */
export function parseMcpImport(text: string, options: McpImportOptions = {}): McpImportResult {
  const input = normalizePaste(text);
  if (!input) return { ok: false, notes: [{ code: "empty-input" }] };
  let read: ReadResult;
  if (looksLikeJson(input)) {
    read = readJsonPaste(input, options.rawPi === true);
  } else if (LOOPBACK_WITHOUT_SCHEME.test(input)) {
    read = readLink(`http://${input}`);
    if (!("error" in read)) {
      for (const entry of read.entries) if ("draft" in entry) entry.draft.note("scheme-assumed", { url: `http://${input}` });
    }
  } else {
    read = looksLikeLink(input) ? readLink(input) : readCommandLinePaste(input);
  }
  if ("error" in read) return { ok: false, notes: [read.error] };

  const notes = [...read.notes];
  const servers: McpImportServer[] = [];
  const taken = [...(options.takenNames ?? [])];
  const inPaste = new Set<string>();
  for (const entry of read.entries) {
    if ("note" in entry) {
      notes.push(entry.note);
      continue;
    }
    const finished = finishDraft(entry.draft);
    if ("note" in finished) {
      notes.push(finished.note);
      continue;
    }
    const server = finished.server;
    let original = server.name;
    const derived = !original;
    if (derived) {
      original = deriveName(server.config);
      if (original) server.notes.push({ code: "name-derived", params: { name: original } });
    }
    // A name pi accepts is kept as written (`pi mcp add _x` writes `_x`); only an invalid one is rewritten.
    let name = isValidServerName(original) ? original : sanitizeServerName(original) || "server";
    if (name !== original && original) {
      server.originalName = server.originalName ?? original;
      server.notes.push({ code: "name-sanitized", params: { original, name } });
    }
    // A derived name avoids every name in use. A name the source chose only
    // avoids the others in this paste: one already in mcp.json is reported, so
    // the panel can ask for another instead of silently adding `name-2`.
    const free = suggestFreeName(name, derived ? [...taken, ...inPaste] : inPaste);
    if (free !== name) {
      server.notes.push({ code: "name-deduplicated", params: { original: name, name: free } });
      name = free;
    }
    if (!derived && taken.includes(name)) {
      server.notes.push({ code: "name-taken", params: { name, suggestedName: suggestFreeName(name, [...taken, ...inPaste]) } });
    }
    server.name = name;
    const problem = validationProblem(name, withFilledPlaceholders(server));
    if (problem) {
      notes.push({ code: "invalid-config", params: { server: name, ...problem } });
      continue;
    }
    noteFinishedConfig(server);
    inPaste.add(name);
    servers.push(server);
  }
  if (servers.length === 0) return { ok: false, notes: notes.length > 0 ? notes : [{ code: "no-servers-found" }] };
  return { ok: true, servers, notes };
}

// ---------------------------------------------------------------------------
// Filling in fields

// ---------------------------------------------------------------------------
// Literal secrets
