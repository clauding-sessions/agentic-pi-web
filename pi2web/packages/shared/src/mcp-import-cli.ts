import { ServerDraft } from "./mcp-import-draft.ts";
import { LITERAL_GRAMMAR } from "./mcp-import-values.ts";
import type { McpImportNote } from "./mcp-import-types.ts";
import type { EntryOutcome } from "./mcp-import-entry.ts";
import { shellAssignment, type ShellWord } from "./shell-words.ts";
import { single, URL_WORD, wordSegments } from "./mcp-import-cli-options.ts";
import { readPiMcpAdd } from "./mcp-import-cli-pi.ts";
import { readClaudeMcpAdd, readClaudeMcpAddJson, readCodeAddMcp, readCodexMcpAdd, readGeminiMcpAdd } from "./mcp-import-cli-clients.ts";

// Command lines: a server's own command (`npx -y @foo/server`, with
// `NAME=value` prefixes), and `pi | claude | codex | gemini mcp add …`, plus
// `code --add-mcp '<json>'`. The words come from `lib/shell-words.ts`, so
// quoting is already removed; a `$NAME` the shell would have expanded is kept
// as a variable part.

export type CommandLineServers = { entries: EntryOutcome[]; notes: McpImportNote[] } | { error: McpImportNote };

function programName(word: ShellWord | undefined): string {
  return (word?.text.split(/[\\/]/).pop() ?? "").replace(/\.(?:cmd|exe|ps1)$/i, "").toLowerCase();
}

/** CLIs reached through a package runner: `npx @earendil-works/pi-coding-agent mcp add …`. */
const CLI_PACKAGES: Record<string, string> = {
  "@earendil-works/pi-coding-agent": "pi",
  "@anthropic-ai/claude-code": "claude",
  "@openai/codex": "codex",
  "@google/gemini-cli": "gemini",
};

/** CLIs whose `mcp` subcommands manage servers; only `claude mcp serve` is a server itself. */
const MANAGEMENT_CLIS = new Set(["pi", "claude", "codex", "gemini"]);
/** `pi install npm:…` and the other package commands of pi's own CLI. */
const PI_PACKAGE_COMMANDS = new Set(["install", "remove", "uninstall", "update", "list", "config"]);

/**
 * Where a command line's program starts: past `NAME=value` words, an `env`
 * and more of them, as the shell and env(1) read them. env's own options are
 * refused: what they do to the environment is not read here.
 */
function commandStart(words: ShellWord[]): number | { error: McpImportNote } {
  let index = 0;
  const skipAssignments = () => {
    for (let word = words[index]; word && shellAssignment(word); word = words[index]) index++;
  };
  skipAssignments();
  if (words[index]?.text === "env") {
    index++;
    if (words[index]?.text.startsWith("-")) {
      return { error: { code: "cli-unknown-option", params: { cli: "env", option: words[index]?.text ?? "" } } };
    }
    skipAssignments();
  }
  return index;
}

/** Reads one command line already split into words. */
export function readCommandLine(words: ShellWord[]): CommandLineServers {
  const start = commandStart(words);
  if (typeof start !== "number") return start;
  // `TOKEN=x pi mcp remove foo` runs pi with that environment: a CLI's own line is read past it.
  return readCliForm(words.slice(start)) ?? single(readServerCommand(words, start));
}

/** A CLI's own command line (`mcp add`, a management command, `--add-mcp`); undefined for a server's command. */
function readCliForm(words: ShellWord[]): CommandLineServers | undefined {
  let start = 0;
  let cli = programName(words[0]);
  if (["npx", "bunx", "pnpx"].includes(cli)) {
    let index = 1;
    while (words[index]?.text.startsWith("-")) index++;
    const pkg = words[index]?.text.replace(/^(@?[^@]+)@.*$/, "$1");
    if (pkg && CLI_PACKAGES[pkg] && words[index + 1]?.text === "mcp") {
      start = index;
      cli = CLI_PACKAGES[pkg];
    }
  }
  const rest = words.slice(start + 1);
  if (rest[0]?.text === "mcp" && rest.length >= 2) {
    const subcommand = rest[1]?.text;
    const args = rest.slice(2);
    if (cli === "pi" && subcommand === "add") return single(readPiMcpAdd(args, rest.slice(1)));
    if (cli === "claude" && subcommand === "add") return single(readClaudeMcpAdd(args));
    if (cli === "claude" && subcommand === "add-json") return single(readClaudeMcpAddJson(args));
    if (cli === "claude" && subcommand === "add-from-claude-desktop") return { error: { code: "claude-desktop-import" } };
    if (cli === "codex" && subcommand === "add") return single(readCodexMcpAdd(args));
    if (cli === "gemini" && subcommand === "add") return single(readGeminiMcpAdd(args));
    if (subcommand === "add" || subcommand === "install") return { error: { code: "cli-unsupported", params: { cli } } };
    // `pi mcp remove x`, `claude mcp login x`…: imported as a server, the Test after Add would run it on the host.
    if (MANAGEMENT_CLIS.has(cli) && subcommand !== undefined && !subcommand.startsWith("-") && !(cli === "claude" && subcommand === "serve")) {
      return { error: { code: "cli-not-a-server", params: { cli, command: `mcp ${subcommand}` } } };
    }
  }
  if (cli === "pi" && rest[0] && PI_PACKAGE_COMMANDS.has(rest[0].text)) {
    return { error: { code: "cli-not-a-server", params: { cli, command: rest[0].text } } };
  }
  if (["code", "code-insiders", "codium", "cursor"].includes(cli) && words.some((word) => word.text === "--add-mcp" || word.text.startsWith("--add-mcp="))) {
    return readCodeAddMcp(words.slice(1));
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// A server's own command line

/** `index`: the program's word, past the environment `commandStart()` found. */
function readServerCommand(words: ShellWord[], index: number): EntryOutcome | { error: McpImportNote } {
  const draft = new ServerDraft("command-line", false);
  draft.transport = "stdio";
  for (const word of words.slice(0, index)) {
    const assignment = shellAssignment(word);
    if (assignment) draft.env.push([assignment.name, wordSegments(assignment.value, LITERAL_GRAMMAR, true)]);
  }
  const command = words[index];
  if (!command) return { error: { code: "no-command-or-url" } };
  draft.command = wordSegments(command.parts, LITERAL_GRAMMAR, false);
  draft.args = words.slice(index + 1).map((word) => wordSegments(word.parts, LITERAL_GRAMMAR, false));
  // `npx mcp-remote <url>` bridges a remote server to stdio; pi can connect to the URL itself.
  const argTexts = words.slice(index + 1).map((word) => word.text);
  const bridged = argTexts.some((arg) => /^mcp-remote(?:@|$)/.test(arg)) ? argTexts.find((arg) => URL_WORD.test(arg)) : undefined;
  if (bridged) draft.note("mcp-remote-bridge", { url: bridged });
  return { draft };
}
