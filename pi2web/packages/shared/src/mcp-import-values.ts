import type { McpImportFieldReason, McpImportPath } from "./mcp-import-types.ts";

// How a value written for another client becomes a pi value: each client's
// reference syntax (grammars), escaping, placeholders, and the paths that
// name a value inside a server entry.

/** Which references a source client replaces in its values. */
export interface ValueGrammar {
  /** `${NAME}`, `${NAME:-x}`, `${env:NAME}`, `${input:id}`, `${userHome}`, `${workspaceFolder}`… */
  dollarBrace: boolean;
  /** `$NAME` (Gemini). */
  bareDollar: boolean;
  /** `%NAME%` (Gemini on Windows), read only in values pi resolves. */
  percent: boolean;
  /** `{env:NAME}` and `{file:path}` (opencode). */
  braceEnv: boolean;
}

export const LITERAL_GRAMMAR: ValueGrammar = { dollarBrace: false, bareDollar: false, percent: false, braceEnv: false };

export const UNION_GRAMMAR: ValueGrammar = { dollarBrace: true, bareDollar: false, percent: true, braceEnv: true };

export const GEMINI_GRAMMAR: ValueGrammar = { ...UNION_GRAMMAR, bareDollar: true };

export const OPENCODE_GRAMMAR: ValueGrammar = { ...LITERAL_GRAMMAR, braceEnv: true };

/** A piece of a value as the source meant it. */
export type Segment =
  | { kind: "text"; text: string }
  /** Already pi syntax, kept as written. */
  | { kind: "pi"; text: string }
  | { kind: "env"; name: string; from: string; fallback?: string; shell?: boolean }
  | { kind: "input"; id: string; from: string }
  | { kind: "home"; from: string }
  | { kind: "workspace"; from: string }
  | { kind: "workspace-basename"; from: string }
  | { kind: "unsupported"; from: string }
  /** A value the source asks the user for: `--client-secret`, a registry header or URL variable. */
  | {
    kind: "prompt";
    id: string;
    reason: McpImportFieldReason;
    label: string;
    from: string;
    secret: boolean;
    description?: string;
    defaultValue?: string;
    optional?: boolean;
    options?: string[];
  };

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const VALUE_TOKEN = /\$\{([^{}]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%|\{(env|file):([^{}]*)\}/g;

function pushText(segments: Segment[], text: string): void {
  if (!text) return;
  const last = segments[segments.length - 1];
  if (last?.kind === "text") last.text += text;
  else segments.push({ kind: "text", text });
}

function dollarBraceSegment(body: string, from: string): Segment | string {
  const env = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(body);
  if (env?.[1]) return { kind: "env", name: env[1], from };
  const input = /^input:(.+)$/.exec(body);
  if (input?.[1]) return { kind: "input", id: input[1], from };
  if (body === "userHome") return { kind: "home", from };
  if (body === "workspaceFolder" || body === "workspaceRoot" || body === "CLAUDE_PROJECT_DIR") {
    return { kind: "workspace", from };
  }
  if (body === "workspaceFolderBasename") return { kind: "workspace-basename", from };
  if (body === "pathSeparator" || body === "/") return "/";
  if (body === "CLAUDE_PLUGIN_ROOT" || body === "CLAUDE_PLUGIN_DATA") return { kind: "unsupported", from };
  if (ENV_NAME.test(body)) return { kind: "env", name: body, from };
  const fallback = /^([A-Za-z_][A-Za-z0-9_]*):?-([\s\S]*)$/.exec(body);
  if (fallback?.[1] !== undefined) return { kind: "env", name: fallback[1], from, fallback: fallback[2] ?? "" };
  // `${command:…}`, `${config:…}` and the like are VS Code variables pi has no equivalent for.
  if (/^[A-Za-z]+:/.test(body)) return { kind: "unsupported", from };
  return from;
}

/** Splits a source value into literal text and the references the source would replace. */
export function parseValue(value: string, grammar: ValueGrammar, resolved: boolean): Segment[] {
  const segments: Segment[] = [];
  let last = 0;
  VALUE_TOKEN.lastIndex = 0;
  for (let match = VALUE_TOKEN.exec(value); match; match = VALUE_TOKEN.exec(value)) {
    const [from, braceBody, bareName, percentName, braceKind, braceArg] = match;
    let segment: Segment | string = from;
    if (braceBody !== undefined && grammar.dollarBrace) {
      segment = dollarBraceSegment(braceBody, from);
    } else if (bareName !== undefined && grammar.bareDollar) {
      segment = { kind: "env", name: bareName, from };
    } else if (percentName !== undefined && grammar.percent && resolved) {
      segment = { kind: "env", name: percentName, from };
    } else if (braceKind !== undefined && grammar.braceEnv) {
      segment = braceKind === "env" && braceArg !== undefined && ENV_NAME.test(braceArg)
        ? { kind: "env", name: braceArg, from }
        : { kind: "unsupported", from };
    } else if (percentName !== undefined || braceKind !== undefined) {
      // Not a reference in this grammar; a `$NAME` inside it may still be one.
      pushText(segments, value.slice(last, match.index + 1));
      last = match.index + 1;
      VALUE_TOKEN.lastIndex = match.index + 1;
      continue;
    }
    pushText(segments, value.slice(last, match.index));
    if (typeof segment === "string") pushText(segments, segment);
    else segments.push(segment);
    last = match.index + from.length;
  }
  pushText(segments, value.slice(last));
  return segments;
}

/**
 * Literal text as pi stores it in a value it resolves: `$` doubled, a leading
 * `!` escaped as `$!`. `atStart: false` for text that follows other parts of
 * the value (a field after a prefix), where a `!` is no command. The one rule
 * every encoder of the importer goes through, so the SDK round-trip test of it
 * sweeps what is written.
 */
export function escapeConfigValue(value: string, { atStart = true }: { atStart?: boolean } = {}): string {
  const doubled = value.replace(/\$/g, "$$$$");
  return atStart && doubled.startsWith("!") ? `$${doubled}` : doubled;
}

/** Whether pi runs this resolved value as a shell command (SDK `isCommandConfigValue`). */
export function isCommandConfigValue(value: string): boolean {
  return value.startsWith("!");
}

/**
 * The environment variables a resolved value reads, as the SDK's
 * `getConfigValueEnvVarNames` finds them: `${NAME}` and `$NAME`, skipping the
 * `$$` and `$!` escapes. A `!command` reads none it declares.
 */
export function configValueEnvVarNames(value: string): string[] {
  if (isCommandConfigValue(value)) return [];
  const names: string[] = [];
  for (let index = 0; index < value.length; index++) {
    if (value[index] !== "$") continue;
    const next = value[index + 1];
    if (next === "$" || next === "!") {
      index++;
      continue;
    }
    if (next === "{") {
      const end = value.indexOf("}", index + 2);
      if (end < 0) continue;
      const name = value.slice(index + 2, end);
      if (ENV_NAME.test(name) && !names.includes(name)) names.push(name);
      index = end;
      continue;
    }
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(value.slice(index + 1));
    if (match) {
      if (!names.includes(match[0])) names.push(match[0]);
      index += match[0].length;
    }
  }
  return names;
}

/** A trailing `$` pi reads as a literal dollar sign, sealed so text appended after it cannot start a reference. */
export function sealPiText(text: string): string {
  const run = /\$+$/.exec(text)?.[0].length ?? 0;
  return run % 2 === 1 ? `${text}$` : text;
}

// ---------------------------------------------------------------------------
// Placeholders

// The `…_here` alternative bounds its run (`{0,80}`): unbounded, a long `a-a-a-…` took quadratic time to refuse.
const PLACEHOLDER_TOKEN =
  /<[A-Za-z][^<>\n]{0,80}>|\{\{\s*[A-Za-z_][\w.-]*\s*\}\}|\b[Yy][Oo][Uu][Rr][_-][A-Za-z0-9_.-]*[A-Za-z0-9]|\b[A-Za-z0-9_-]{0,80}[A-Za-z0-9][_-](?:HERE|[Hh]ere)\b|\b(?:REPLACE[_-]?ME|CHANGE[_-]?ME|PLACEHOLDER)\b|\bMY_[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PAT)\b|\b(?:sk|pk|ghp|gho|github_pat|glpat|xoxb|xoxp)[_-][xX*]{4,}\b|\b[xX]{6,}\b/g;

const WHOLE_PLACEHOLDER = /^(?:\.\.\.|…|\*{3,}|x{3,}|TODO|FIXME|changeme|change[-_]me|replace[-_]?me|placeholder|redacted|\[[^\]]+\])$/i;

const PLACEHOLDER_PATH =
  /(?:^|[\\/])(?:path[\\/]to(?:[\\/]|$)|Users[\\/](?:username|yourname|your[-_][A-Za-z_-]+|user[-_]?name|<[^>]+>)(?:[\\/]|$)|home[\\/](?:username|yourname|your[-_][A-Za-z_-]+|<[^>]+>)(?:[\\/]|$))/i;

const AUTH_SCHEME = /^(Bearer|Basic|Token|Bot|ApiKey|Api-Key)\s+(.+)$/i;

/** Spans of placeholder text inside a literal: `YOUR_TOKEN`, `<api-key>`, `{{KEY}}`, `api_key_here`… */
export function placeholderSpans(text: string): [start: number, end: number][] {
  const trimmed = text.trim();
  if (WHOLE_PLACEHOLDER.test(trimmed)) {
    const start = text.indexOf(trimmed);
    return [[start, start + trimmed.length]];
  }
  const scheme = AUTH_SCHEME.exec(trimmed);
  if (scheme?.[2] !== undefined && WHOLE_PLACEHOLDER.test(scheme[2].trim())) {
    const start = text.lastIndexOf(scheme[2].trim());
    return [[start, start + scheme[2].trim().length]];
  }
  const spans: [number, number][] = [];
  PLACEHOLDER_TOKEN.lastIndex = 0;
  for (let match = PLACEHOLDER_TOKEN.exec(text); match; match = PLACEHOLDER_TOKEN.exec(text)) {
    // `@scope/your-thing` names a package; only an upper-case `YOUR_…` is a placeholder there.
    if (/^your[-_]/.test(match[0]) && /[@/]/.test(text[match.index - 1] ?? "")) continue;
    spans.push([match.index, match.index + match[0].length]);
  }
  return spans;
}

/** Example paths from someone else's machine: `/Users/username/…`, `/path/to/…`, `C:\Users\<you>\…`. */
export function isPlaceholderPath(value: string): boolean {
  return PLACEHOLDER_PATH.test(value);
}

// ---------------------------------------------------------------------------
// Paths

export function pathKey(path: McpImportPath): string {
  return path.join("\u0000");
}

/** `env.API_KEY`, `headers.Authorization`, `args[2]`, `oauth.clientSecret`: a technical label, not prose. */
export function pathLabel(path: McpImportPath): string {
  if (path[0] === "args") return `args[${path[1]}]`;
  return path.join(".");
}

/** Values the SDK resolves (`${NAME}`, `$NAME`, `!command`, `$$`, `$!`); everything else is used raw. */
export function isResolvedPath(path: McpImportPath): boolean {
  return path[0] === "env" || path[0] === "headers" || (path[0] === "oauth" && path[1] === "clientSecret");
}

/** Values in which pi expands a leading `~` to the home directory. */
export function expandsHome(path: McpImportPath): boolean {
  return path[0] === "command" || path[0] === "args" || path[0] === "cwd";
}

export const HOME_VARIABLES = new Set(["HOME", "USERPROFILE"]);
