import { resolveMcpExposure, validationProblem } from "./mcp-import-validate.ts";
import { type DraftOAuth, ServerDraft } from "./mcp-import-draft.ts";
import type { Segment } from "./mcp-import-values.ts";
import type { McpImportNote } from "./mcp-import-types.ts";
import type { EntryOutcome } from "./mcp-import-entry.ts";
import type { ShellWord, ShellWordPart } from "./shell-words.ts";
import { splitWordParts, wordSegments } from "./mcp-import-cli-options.ts";

// pi mcp add: a port of the SDK's `parseOptions` / `parsePairs` / `add`
// (dist/extensions/mcp/cli.js), which are module-private and write the file.

type PiOptionKind = "flag" | "value" | "list";

const PI_ADD_OPTIONS: Record<string, PiOptionKind> = {
  local: "flag",
  url: "value",
  env: "list",
  cwd: "value",
  header: "list",
  "bearer-token-env-var": "value",
  "oauth-client-id": "value",
  "oauth-client-secret": "value",
  "oauth-callback-port": "value",
  "oauth-client-name": "value",
  "oauth-client-registration": "value",
  exposure: "value",
  description: "value",
};

const PI_OPTION_ALIASES = new Map([["-l", "--local"]]);

const PI_HTTP_ONLY = [
  "header",
  "bearer-token-env-var",
  "oauth-client-id",
  "oauth-client-secret",
  "oauth-callback-port",
  "oauth-client-name",
  "oauth-client-registration",
];

const PI_STDIO_ONLY = ["env", "cwd"];

export function readPiMcpAdd(args: ShellWord[], mcpArgs: ShellWord[]): EntryOutcome | { error: McpImportNote } {
  // `pi mcp` prints its help for `--help` or `-h` anywhere, even after `--`.
  if (mcpArgs.some((word) => word.text === "--help" || word.text === "-h")) return { error: { code: "pi-help" } };
  const positional: ShellWord[] = [];
  const values = new Map<string, ShellWord | true>();
  const lists = new Map<string, ShellWord[]>();
  for (let index = 0; index < args.length; index++) {
    const arg = PI_OPTION_ALIASES.get((args[index] as ShellWord).text) ?? (args[index] as ShellWord).text;
    if (arg === "--" || positional.length >= 2) {
      positional.push(...args.slice(arg === "--" ? index + 1 : index));
      break;
    }
    if (!arg.startsWith("--")) {
      positional.push(args[index] as ShellWord);
      continue;
    }
    const name = arg.slice(2);
    const kind = PI_ADD_OPTIONS[name];
    if (!kind) return { error: { code: "cli-unknown-option", params: { cli: "pi", option: arg } } };
    if (kind === "flag") {
      values.set(name, true);
      continue;
    }
    const value = args[++index];
    if (value === undefined) return { error: { code: "cli-option-needs-value", params: { cli: "pi", option: arg } } };
    if (kind === "list") lists.set(name, [...(lists.get(name) ?? []), value]);
    else values.set(name, value);
  }
  const [nameWord, ...command] = positional;
  const url = values.get("url");
  // pi checks `!name`, so an empty name (`pi mcp add "" …`) is a usage error too.
  if (!nameWord || nameWord.text === "" || (url === undefined) === (command.length === 0)) {
    return { error: { code: "cli-usage", params: { cli: "pi" } } };
  }
  const value = (option: string): ShellWord | undefined => {
    const found = values.get(option);
    return found === true ? undefined : found;
  };
  const misplaced = (url === undefined ? PI_HTTP_ONLY : PI_STDIO_ONLY).find((option) => values.has(option) || lists.has(option));
  if (misplaced) {
    return { error: { code: "cli-option-wrong-transport", params: { cli: "pi", option: `--${misplaced}`, transport: url === undefined ? "stdio" : "http" } } };
  }

  const draft = new ServerDraft("pi-mcp-add", true);
  draft.name = nameWord.text;
  draft.scopeHint = values.has("local") ? "project" : "global";
  const pairs = (option: string, separator = "="): [string, ShellWordPart[]][] | { error: McpImportNote } => {
    const result: [string, ShellWordPart[]][] = [];
    for (const word of lists.get(option) ?? []) {
      const split = splitWordParts(word.parts, separator);
      if (!split || split[0] === "") return { error: { code: "cli-invalid-pair", params: { cli: "pi", option: `--${option}`, value: word.text } } };
      // A repeated key keeps its first position and its last value, as in a JavaScript object.
      const existing = result.findIndex(([key]) => key === split[0]);
      if (existing >= 0) result[existing] = split;
      else result.push(split);
    }
    return result;
  };
  const config: Record<string, unknown> = {};
  if (url !== undefined && url !== true) {
    draft.transport = "http";
    draft.url = wordSegments(url.parts, "pi", false);
    const headers = pairs("header");
    if ("error" in headers) return headers;
    for (const [key, parts] of headers) draft.headers.push([key, wordSegments(parts, "pi", true)]);
    const bearer = value("bearer-token-env-var");
    if (bearer !== undefined) {
      const authorization: [string, Segment[]] = ["Authorization", [{ kind: "pi", text: `Bearer \${${bearer.text}}` }]];
      const at = draft.headers.findIndex(([key]) => key === "Authorization");
      if (at >= 0) draft.headers[at] = authorization;
      else draft.headers.push(authorization);
    }
    const clientId = value("oauth-client-id");
    const clientSecret = value("oauth-client-secret");
    const port = value("oauth-callback-port");
    const clientName = value("oauth-client-name");
    const registration = value("oauth-client-registration");
    if (clientId) draft.oauth.clientId = wordSegments(clientId.parts, "pi", false);
    if (clientSecret) draft.oauth.clientSecret = wordSegments(clientSecret.parts, "pi", true);
    if (port) draft.oauth.callbackPort = Number(port.text);
    if (clientName) draft.oauth.clientName = wordSegments(clientName.parts, "pi", false);
    // validationProblem() refuses any other value below, as pi does.
    if (registration) draft.oauth.clientRegistration = registration.text as DraftOAuth["clientRegistration"];
    // A variable the shell would have replaced becomes a field; validate the rest.
    config.url = url.parts.some((part) => part.type === "variable") ? "https://placeholder.invalid/" : url.text;
    if (port || clientName || registration) {
      config.oauth = {
        ...(clientId ? { clientId: clientId.text } : {}),
        ...(port ? { callbackPort: Number(port.text) } : {}),
        ...(clientName ? { clientName: clientName.text } : {}),
        ...(registration ? { clientRegistration: registration.text } : {}),
      };
    }
  } else {
    draft.transport = "stdio";
    const env = pairs("env");
    if ("error" in env) return env;
    for (const [key, parts] of env) draft.env.push([key, wordSegments(parts, "pi", true)]);
    const [executable, ...commandArgs] = command as [ShellWord, ...ShellWord[]];
    draft.command = wordSegments(executable.parts, "pi", false);
    draft.args = commandArgs.map((word) => wordSegments(word.parts, "pi", false));
    const cwd = value("cwd");
    if (cwd) draft.cwd = wordSegments(cwd.parts, "pi", false);
    config.command = executable.text;
  }
  // pi writes the validator's copy, so an old exposure name (`codemode-deferred`) is written as what it now means.
  const exposure = value("exposure");
  if (exposure !== undefined) {
    config.exposure = exposure.text;
    draft.exposure = resolveMcpExposure(exposure.text) ?? (exposure.text as ServerDraft["exposure"]);
  }
  const description = value("description");
  if (description !== undefined) {
    config.description = description.text;
    draft.description = description.text;
  }
  // pi validates before writing; the name is checked (and sanitized) by the importer like any other.
  const problem = validationProblem("server", config);
  if (problem) return { note: { code: "invalid-config", params: { server: nameWord.text, ...problem } } };
  return { draft };
}
