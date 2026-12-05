import { ServerDraft, timeoutFromMilliseconds } from "./mcp-import-draft.ts";
import { GEMINI_GRAMMAR, LITERAL_GRAMMAR, UNION_GRAMMAR } from "./mcp-import-values.ts";
import type { McpImportNote } from "./mcp-import-types.ts";
import { type EntryOutcome, mapServerEntry, mapToolFilters, siblingMcpUrl, sseRefusal } from "./mcp-import-entry.ts";
import { isRecord } from "./is-record.ts";
import { parseJsonc } from "./jsonc.ts";
import { literalWord, type ShellWord } from "./shell-words.ts";
import {
  addEnvPairs,
  addHeaderPairs,
  inlineValue,
  isEnvPair,
  isHeaderPair,
  noteArgOptions,
  type OptionSpec,
  parseCliOptions,
  remoteOrLocal,
  scopeHint,
  wordSegments,
} from "./mcp-import-cli-options.ts";
import type { CommandLineServers } from "./mcp-import-cli.ts";
import { errorMessage } from "./error-message.ts";

// Other clients' command lines: `claude mcp add` and `add-json`,
// `codex mcp add`, `gemini mcp add`, and VS Code's `code --add-mcp '<json>'`.

// ---------------------------------------------------------------------------
// claude mcp add [options] <name> <commandOrUrl> [args...]

const CLAUDE_OPTIONS: Record<string, OptionSpec> = {
  "-t": { name: "transport", kind: "value" },
  "--transport": { name: "transport", kind: "value" },
  "-e": { name: "env", kind: "variadic" },
  "--env": { name: "env", kind: "variadic" },
  "-H": { name: "header", kind: "variadic" },
  "--header": { name: "header", kind: "variadic" },
  "-s": { name: "scope", kind: "value" },
  "--scope": { name: "scope", kind: "value" },
  "--client-id": { name: "client-id", kind: "value" },
  "--client-secret": { name: "client-secret", kind: "flag" },
  "--callback-port": { name: "callback-port", kind: "value" },
  "--no-browser": { name: "no-browser", kind: "flag" },
};

/**
 * Claude's `-e` and `-H` take several values. Its own parser keeps reading
 * them into the server name (anthropics/claude-code#23365); this one stops at
 * a word that is not `KEY=value` (or `Name: value`, and not a URL).
 */
function claudeVariadic(name: string, word: ShellWord): boolean {
  return name === "env" ? isEnvPair(word) : isHeaderPair(word);
}

export function readClaudeMcpAdd(words: ShellWord[]): EntryOutcome | { error: McpImportNote } {
  const parsed = parseCliOptions("claude", words, CLAUDE_OPTIONS, { asArgAfter: 2, variadic: claudeVariadic });
  if ("error" in parsed) return { error: parsed.error };
  const draft = new ServerDraft("claude-mcp-add", false);
  const transport = remoteOrLocal(draft, "claude", parsed.values.get("transport"), [...parsed.positional, ...parsed.afterDashDash], UNION_GRAMMAR);
  if (typeof transport !== "string") return transport.code === "cli-usage" ? { error: transport } : { note: transport };
  noteArgOptions(draft, parsed, "claude");
  draft.scopeHint = scopeHint(parsed.values.get("scope"));
  if (transport === "http") {
    if (parsed.lists.has("env")) draft.note("cli-option-wrong-transport", { cli: "claude", option: "--env", transport: "http" });
    const problem = addHeaderPairs(draft, parsed.lists.get("header"), UNION_GRAMMAR, "claude");
    if (problem) return { error: problem };
    const clientId = parsed.values.get("client-id");
    if (clientId && clientId !== true) draft.oauth.clientId = wordSegments(clientId.parts, UNION_GRAMMAR, false);
    if (parsed.values.has("client-secret")) addClientSecretPrompt(draft);
    const port = parsed.values.get("callback-port");
    if (port && port !== true) setCallbackPort(draft, port.text);
  } else {
    for (const option of ["header", "client-id", "client-secret", "callback-port"]) {
      if (parsed.lists.has(option) || parsed.values.has(option)) {
        draft.note("cli-option-wrong-transport", { cli: "claude", option: parsed.seen.get(option) ?? `--${option}`, transport: "stdio" });
      }
    }
    const problem = addEnvPairs(draft, parsed.lists.get("env"), UNION_GRAMMAR, "claude");
    if (problem) return { error: problem };
  }
  return { draft };
}

/** Claude's `--client-secret` asks for the secret instead of taking it on the command line. */
function addClientSecretPrompt(draft: ServerDraft): void {
  draft.oauth.clientSecret = [{ kind: "prompt", id: "oauth.clientSecret", reason: "client-secret", label: "clientSecret", from: "", secret: true }];
  draft.note("client-secret-prompt");
}

function setCallbackPort(draft: ServerDraft, text: string): void {
  const port = Number(text);
  if (Number.isInteger(port) && port >= 1 && port <= 65535) draft.oauth.callbackPort = port;
  else draft.note("callback-port-dropped", { value: text });
}

// claude mcp add-json <name> '<json>' [--scope <scope>] [--client-secret]
const CLAUDE_ADD_JSON_OPTIONS: Record<string, OptionSpec> = {
  "-s": { name: "scope", kind: "value" },
  "--scope": { name: "scope", kind: "value" },
  "--client-secret": { name: "client-secret", kind: "flag" },
};

export function readClaudeMcpAddJson(words: ShellWord[]): EntryOutcome | { error: McpImportNote } {
  const parsed = parseCliOptions("claude", words, CLAUDE_ADD_JSON_OPTIONS, { asArgAfter: Number.POSITIVE_INFINITY });
  if ("error" in parsed) return { error: parsed.error };
  const [nameWord, jsonWord, ...extra] = [...parsed.positional, ...parsed.afterDashDash];
  if (!nameWord || !jsonWord || extra.length > 0) return { error: { code: "cli-usage", params: { cli: "claude" } } };
  const json = parseJsonWord(jsonWord);
  if ("error" in json) return json;
  const outcome = mapServerEntry(nameWord.text, json.value, { source: "claude-mcp-add-json", flavor: "mcp-servers", rawPi: false });
  if ("note" in outcome) return outcome;
  outcome.draft.scopeHint = scopeHint(parsed.values.get("scope"));
  if (parsed.values.has("client-secret") && outcome.draft.transport === "http" && !outcome.draft.oauth.clientSecret) {
    addClientSecretPrompt(outcome.draft);
  }
  return outcome;
}

function parseJsonWord(word: ShellWord): { value: Record<string, unknown> } | { error: McpImportNote } {
  const text = literalWord(word) ?? word.text;
  let value: unknown;
  try {
    value = parseJsonc(text);
  } catch (error) {
    return { error: { code: "invalid-json", params: { detail: errorMessage(error) } } };
  }
  if (!isRecord(value)) return { error: { code: "no-servers-found" } };
  return { value };
}

// ---------------------------------------------------------------------------
// codex mcp add [OPTIONS] <NAME> (--url <URL> | -- <COMMAND>...)

const CODEX_OPTIONS: Record<string, OptionSpec> = {
  "--env": { name: "env", kind: "list" },
  "--url": { name: "url", kind: "value" },
  "--bearer-token-env-var": { name: "bearer-token-env-var", kind: "value" },
  "--oauth-client-id": { name: "oauth-client-id", kind: "value" },
  "--oauth-resource": { name: "oauth-resource", kind: "value" },
  "-c": { name: "config", kind: "value" },
  "--config": { name: "config", kind: "value" },
  "--enable": { name: "enable", kind: "value" },
  "--disable": { name: "disable", kind: "value" },
};

export function readCodexMcpAdd(words: ShellWord[]): EntryOutcome | { error: McpImportNote } {
  const parsed = parseCliOptions("codex", words, CODEX_OPTIONS, { asArgAfter: Number.POSITIVE_INFINITY, stopAfter: 2 });
  if ("error" in parsed) return { error: parsed.error };
  const dashDash = parsed.afterDashDash;
  const envWords = parsed.lists.get("env") ?? [];
  const [nameWord, ...extra] = parsed.positional;
  // `--` is required before the command; a command right after the name is read the same way.
  const command = dashDash.length > 0 ? dashDash : extra;
  const url = parsed.values.get("url");
  if (!nameWord || (url === undefined) === (command.length === 0) || (dashDash.length > 0 && extra.length > 0)) {
    return { error: { code: "cli-usage", params: { cli: "codex" } } };
  }
  const draft = new ServerDraft("codex-mcp-add", false);
  draft.name = nameWord.text;
  for (const option of ["config", "enable", "disable"]) {
    if (parsed.values.has(option)) draft.note("cli-option-ignored", { cli: "codex", option: parsed.seen.get(option) ?? option });
  }
  if (parsed.values.has("oauth-resource")) draft.note("oauth-option-dropped", { key: "--oauth-resource" });
  if (url !== undefined && url !== true) {
    if (envWords.length > 0) {
      return { error: { code: "cli-option-wrong-transport", params: { cli: "codex", option: "--env", transport: "http" } } };
    }
    // Codex speaks streamable HTTP only; a legacy `/sse` address is refused with `/mcp` offered.
    if (siblingMcpUrl(url.text) !== undefined) return { note: sseRefusal(nameWord.text, url.text) };
    draft.transport = "http";
    draft.url = wordSegments(url.parts, LITERAL_GRAMMAR, false);
    const bearer = parsed.values.get("bearer-token-env-var");
    if (bearer && bearer !== true) {
      draft.headers.push(["Authorization", [{ kind: "text", text: "Bearer " }, { kind: "env", name: bearer.text, from: `\${${bearer.text}}` }]]);
    }
    const clientId = parsed.values.get("oauth-client-id");
    if (clientId && clientId !== true) draft.oauth.clientId = wordSegments(clientId.parts, LITERAL_GRAMMAR, false);
  } else {
    for (const option of ["bearer-token-env-var", "oauth-client-id", "oauth-resource"]) {
      if (parsed.values.has(option)) {
        return { error: { code: "cli-option-wrong-transport", params: { cli: "codex", option: `--${option}`, transport: "stdio" } } };
      }
    }
    draft.transport = "stdio";
    const problem = addEnvPairs(draft, envWords, LITERAL_GRAMMAR, "codex");
    if (problem) return { error: problem };
    draft.command = wordSegments(command[0]?.parts ?? [], LITERAL_GRAMMAR, false);
    draft.args = command.slice(1).map((word) => wordSegments(word.parts, LITERAL_GRAMMAR, false));
  }
  return { draft };
}

// ---------------------------------------------------------------------------
// gemini mcp add [options] <name> <commandOrUrl> [args...]

const GEMINI_OPTIONS: Record<string, OptionSpec> = {
  "-s": { name: "scope", kind: "value" },
  "--scope": { name: "scope", kind: "value" },
  "-t": { name: "transport", kind: "value" },
  "--transport": { name: "transport", kind: "value" },
  "--type": { name: "transport", kind: "value" },
  "-e": { name: "env", kind: "list" },
  "--env": { name: "env", kind: "list" },
  "-H": { name: "header", kind: "list" },
  "--header": { name: "header", kind: "list" },
  "--timeout": { name: "timeout", kind: "value" },
  "--trust": { name: "trust", kind: "flag" },
  "--description": { name: "description", kind: "value" },
  "--include-tools": { name: "include-tools", kind: "value" },
  "--includeTools": { name: "include-tools", kind: "value" },
  "--exclude-tools": { name: "exclude-tools", kind: "value" },
  "--excludeTools": { name: "exclude-tools", kind: "value" },
};

export function readGeminiMcpAdd(words: ShellWord[]): EntryOutcome | { error: McpImportNote } {
  // yargs gives `-e` and `-H` one value each (`nargs: 1`); repeating the flag adds more.
  const parsed = parseCliOptions("gemini", words, GEMINI_OPTIONS, { asArgAfter: 2 });
  if ("error" in parsed) return { error: parsed.error };
  const draft = new ServerDraft("gemini-mcp-add", false);
  const transport = remoteOrLocal(draft, "gemini", parsed.values.get("transport"), [...parsed.positional, ...parsed.afterDashDash], GEMINI_GRAMMAR);
  if (typeof transport !== "string") return transport.code === "cli-usage" ? { error: transport } : { note: transport };
  draft.scopeHint = scopeHint(parsed.values.get("scope"));
  if (transport === "http") {
    if (parsed.lists.has("env")) draft.note("cli-option-wrong-transport", { cli: "gemini", option: "--env", transport: "http" });
    const problem = addHeaderPairs(draft, parsed.lists.get("header"), GEMINI_GRAMMAR, "gemini");
    if (problem) return { error: problem };
  } else {
    if (parsed.lists.has("header")) draft.note("cli-option-wrong-transport", { cli: "gemini", option: "--header", transport: "stdio" });
    const problem = addEnvPairs(draft, parsed.lists.get("env"), GEMINI_GRAMMAR, "gemini");
    if (problem) return { error: problem };
  }
  const timeout = parsed.values.get("timeout");
  if (timeout && timeout !== true) timeoutFromMilliseconds(draft, Number(timeout.text));
  for (const option of ["trust", "description"]) {
    if (parsed.values.has(option)) draft.note("cli-option-ignored", { cli: "gemini", option: `--${option}` });
  }
  const csv = (name: string) => {
    const word = parsed.values.get(name);
    return word && word !== true ? word.text.split(",").map((tool) => tool.trim()).filter(Boolean) : undefined;
  };
  mapToolFilters(draft, csv("include-tools"), csv("exclude-tools"));
  return { draft };
}

// ---------------------------------------------------------------------------
// code --add-mcp '{"name": …}' (VS Code's command line)

export function readCodeAddMcp(words: ShellWord[]): CommandLineServers {
  const entries: EntryOutcome[] = [];
  for (let index = 0; index < words.length; index++) {
    const text = (words[index] as ShellWord).text;
    let jsonWord: ShellWord | undefined;
    if (text === "--add-mcp") jsonWord = words[++index];
    else if (text.startsWith("--add-mcp=")) jsonWord = inlineValue(words[index] as ShellWord, "--add-mcp=".length);
    else continue;
    if (!jsonWord) return { error: { code: "cli-option-needs-value", params: { cli: "code", option: "--add-mcp" } } };
    const json = parseJsonWord(jsonWord);
    if ("error" in json) return json;
    entries.push(mapServerEntry(undefined, json.value, { source: "vscode-add-mcp", flavor: "vscode", rawPi: false }));
  }
  return { entries, notes: [] };
}
