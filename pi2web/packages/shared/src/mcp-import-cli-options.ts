import type { ServerDraft } from "./mcp-import-draft.ts";
import { parseValue, type Segment, type ValueGrammar } from "./mcp-import-values.ts";
import type { McpImportNote } from "./mcp-import-types.ts";
import { type EntryOutcome, siblingMcpUrl, sseRefusal } from "./mcp-import-entry.ts";
import type { ShellWord, ShellWordPart } from "./shell-words.ts";
import type { CommandLineServers } from "./mcp-import-cli.ts";

// What the command-line readers share: a shell word read through a client's
// value grammar, option parsing with each client's option table, and the
// env and header pairs every `mcp add` takes.

/** pi's own reading of a value, or another client's grammar applied after the shell removed its quotes. */
type WordGrammar = ValueGrammar | "pi";

/**
 * A shell word as segments: text through the client's grammar, `$NAME` as a
 * variable the shell would expand. Quoted and unquoted text next to each
 * other is one string by the time the CLI reads it (`'A=$'B` is `A=$B`), so
 * adjacent text parts are joined before the grammar reads them.
 */
export function wordSegments(parts: readonly ShellWordPart[], grammar: WordGrammar, resolved: boolean): Segment[] {
  const segments: Segment[] = [];
  let text = "";
  const flush = () => {
    if (!text) return;
    if (grammar === "pi") segments.push({ kind: "pi", text });
    else segments.push(...parseValue(text, grammar, resolved));
    text = "";
  };
  for (const part of parts) {
    if (part.type === "variable") {
      flush();
      segments.push({ kind: "env", name: part.name, from: part.raw, shell: true, ...(part.fallback !== undefined ? { fallback: part.fallback } : {}) });
    } else {
      text += part.value;
    }
  }
  flush();
  return segments;
}

/** Splits a word's parts at the first `separator` in its text; undefined when the text has none. */
export function splitWordParts(parts: readonly ShellWordPart[], separator: string): [key: string, value: ShellWordPart[]] | undefined {
  let key = "";
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index] as ShellWordPart;
    if (part.type === "variable") {
      key += part.raw;
      continue;
    }
    const at = part.value.indexOf(separator);
    if (at < 0) {
      key += part.value;
      continue;
    }
    key += part.value.slice(0, at);
    const remainder = part.value.slice(at + separator.length);
    return [key, [...(remainder ? [{ ...part, value: remainder }] : []), ...parts.slice(index + 1)]];
  }
  return undefined;
}

function trimParts(parts: ShellWordPart[]): ShellWordPart[] {
  const result = parts.map((part) => ({ ...part }));
  const first = result[0];
  if (first?.type === "text") first.value = first.value.replace(/^\s+/, "");
  const last = result[result.length - 1];
  if (last?.type === "text") last.value = last.value.replace(/\s+$/, "");
  return result;
}

export const URL_WORD = /^https?:\/\//i;

const WS_WORD = /^wss?:\/\//i;

export function single(outcome: EntryOutcome | { error: McpImportNote }): CommandLineServers {
  return "error" in outcome ? { error: outcome.error } : { entries: [outcome], notes: [] };
}

// ---------------------------------------------------------------------------
// Options of the other CLIs

export interface OptionSpec {
  name: string;
  /** `list` takes one value per flag and may repeat; `variadic` takes every following value it accepts. */
  kind: "flag" | "value" | "list" | "variadic";
}

interface ParsedOptions {
  positional: ShellWord[];
  afterDashDash: ShellWord[];
  values: Map<string, ShellWord | true>;
  lists: Map<string, ShellWord[]>;
  /** Options seen, as written, for notes. */
  seen: Map<string, string>;
}

/**
 * Options anywhere before `--` (commander, clap and yargs all allow that),
 * `--name=value` included; the words after `--` are returned separately.
 * `asArgAfter` positionals in, an unknown option is a server argument rather
 * than an error, which is what the user meant. `stopAfter` positionals in,
 * every remaining word is positional, as with pi's own `maxPositionals`.
 */
export function parseCliOptions(
  cli: string,
  words: ShellWord[],
  specs: Record<string, OptionSpec>,
  options: { asArgAfter: number; stopAfter?: number; variadic?: (name: string, word: ShellWord) => boolean },
): ParsedOptions | { error: McpImportNote } {
  const parsed: ParsedOptions = { positional: [], afterDashDash: [], values: new Map(), lists: new Map(), seen: new Map() };
  for (let index = 0; index < words.length; index++) {
    const word = words[index] as ShellWord;
    const text = word.text;
    if (text === "--") {
      parsed.afterDashDash.push(...words.slice(index + 1));
      break;
    }
    if (options.stopAfter !== undefined && parsed.positional.length >= options.stopAfter) {
      parsed.positional.push(...words.slice(index));
      break;
    }
    if (!text.startsWith("-") || text === "-") {
      parsed.positional.push(word);
      continue;
    }
    const equals = text.startsWith("--") ? text.indexOf("=") : -1;
    const flag = equals > 0 ? text.slice(0, equals) : text;
    const spec = specs[flag];
    if (!spec) {
      if (parsed.positional.length >= options.asArgAfter) {
        parsed.positional.push(word);
        parsed.seen.set(`as-arg:${flag}`, flag);
        continue;
      }
      return { error: { code: "cli-unknown-option", params: { cli, option: flag } } };
    }
    parsed.seen.set(spec.name, flag);
    if (spec.kind === "flag") {
      parsed.values.set(spec.name, true);
      continue;
    }
    const inline: ShellWord | undefined = equals > 0 ? inlineValue(word, equals + 1) : undefined;
    if (spec.kind === "value" || spec.kind === "list") {
      const value = inline ?? words[++index];
      if (value === undefined) return { error: { code: "cli-option-needs-value", params: { cli, option: flag } } };
      if (spec.kind === "value") parsed.values.set(spec.name, value);
      else parsed.lists.set(spec.name, [...(parsed.lists.get(spec.name) ?? []), value]);
      continue;
    }
    const collected: ShellWord[] = inline ? [inline] : [];
    if (!inline) {
      while (index + 1 < words.length && options.variadic?.(spec.name, words[index + 1] as ShellWord)) collected.push(words[++index] as ShellWord);
    }
    if (collected.length === 0) return { error: { code: "cli-option-needs-value", params: { cli, option: flag } } };
    parsed.lists.set(spec.name, [...(parsed.lists.get(spec.name) ?? []), ...collected]);
  }
  return parsed;
}

/** The value of `--name=value` as its own word, keeping the parts after the `=`. */
export function inlineValue(word: ShellWord, offset: number): ShellWord {
  let skipped = 0;
  const parts: ShellWordPart[] = [];
  for (const part of word.parts) {
    const length = part.type === "text" ? part.value.length : part.raw.length;
    if (skipped >= offset) parts.push(part);
    else if (skipped + length > offset && part.type === "text") parts.push({ ...part, value: part.value.slice(offset - skipped) });
    skipped += length;
  }
  return { parts, text: word.text.slice(offset) };
}

const ENV_PAIR = /^[A-Za-z_][A-Za-z0-9_]*=/;

const HEADER_PAIR = /^[^\s:]+:/;

export function isEnvPair(word: ShellWord): boolean {
  return ENV_PAIR.test(word.text);
}

export function isHeaderPair(word: ShellWord): boolean {
  return HEADER_PAIR.test(word.text) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(word.text);
}

export function addEnvPairs(draft: ServerDraft, words: ShellWord[] | undefined, grammar: ValueGrammar, cli: string): McpImportNote | undefined {
  for (const word of words ?? []) {
    const split = splitWordParts(word.parts, "=");
    if (!split || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(split[0])) return { code: "cli-invalid-pair", params: { cli, option: "--env", value: word.text } };
    draft.env.push([split[0], wordSegments(split[1], grammar, true)]);
  }
  return undefined;
}

export function addHeaderPairs(draft: ServerDraft, words: ShellWord[] | undefined, grammar: ValueGrammar, cli: string): McpImportNote | undefined {
  for (const word of words ?? []) {
    const split = splitWordParts(word.parts, ":");
    const key = split?.[0].trim();
    if (!split || !key) return { code: "cli-invalid-pair", params: { cli, option: "--header", value: word.text } };
    const parts = trimParts(split[1]);
    if (key.toLowerCase() === "authorization" && parts.every((part) => part.type === "text" && part.value === "")) {
      draft.note("empty-authorization-dropped");
      continue;
    }
    draft.headers.push([key, wordSegments(parts, grammar, true)]);
  }
  return undefined;
}

export function scopeHint(value: ShellWord | true | undefined): "global" | "project" | undefined {
  if (value === undefined || value === true) return undefined;
  if (value.text === "user") return "global";
  if (value.text === "project") return "project";
  return undefined;
}

export function noteArgOptions(draft: ServerDraft, parsed: ParsedOptions, cli: string): void {
  for (const [key, option] of parsed.seen) {
    if (key.startsWith("as-arg:")) draft.note("cli-option-as-arg", { cli, option });
  }
}

/** `claude mcp add` / `gemini mcp add`: `<name> <commandOrUrl> [args...]` after the options. */
export function remoteOrLocal(
  draft: ServerDraft,
  cli: string,
  transportWord: ShellWord | true | undefined,
  positional: ShellWord[],
  grammar: ValueGrammar,
): McpImportNote | "http" | "stdio" {
  const [nameWord, target, ...args] = positional;
  if (!nameWord || !target) return { code: "cli-usage", params: { cli } };
  draft.name = nameWord.text;
  const explicit = transportWord === undefined || transportWord === true ? undefined : transportWord.text.toLowerCase();
  let transport: string;
  if (explicit === undefined) {
    transport = URL_WORD.test(target.text) ? "http" : WS_WORD.test(target.text) ? "ws" : "stdio";
    // A guessed transport for a legacy `/sse` address is refused like a pasted URL, with `/mcp` offered.
    if (transport === "http" && siblingMcpUrl(target.text) !== undefined) return sseRefusal(nameWord.text, target.text);
    if (transport === "http" && cli === "gemini") draft.note("transport-assumed-http");
  } else {
    transport = explicit === "streamable-http" ? "http" : explicit;
  }
  if (transport === "sse") return sseRefusal(nameWord.text, target.text);
  if (transport === "ws") return { code: "websocket-transport", params: { server: nameWord.text, url: target.text } };
  if (transport === "http") {
    draft.transport = "http";
    draft.url = wordSegments(target.parts, grammar, false);
    if (args.length > 0) draft.note("cli-extra-arguments", { cli, arguments: args.map((word) => word.text).join(" ") });
    return "http";
  }
  if (transport !== "stdio") return { code: "unsupported-transport", params: { server: nameWord.text, type: transport } };
  draft.transport = "stdio";
  draft.command = wordSegments(target.parts, grammar, false);
  draft.args = args.map((word) => wordSegments(word.parts, grammar, false));
  return "stdio";
}
