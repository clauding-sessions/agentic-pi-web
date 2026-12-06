// The add pane's notes as text: what the importer (@pi2web/shared/mcp-import, run again by the route) noticed in a paste, and
// the examples it offers.

import { MCP_IMPORT_NOTE_SEVERITY, type McpImportField, type McpImportFormat, type McpImportNote, type McpImportNoteSeverity } from "@pi2web/shared/mcp-import-types";
import { revealHiddenCharacters } from "@/lib/mcp-settings/mcp-server-display";
import type { Translate } from "@/lib/i18n/types";

/** The i18n key of each importer note; some codes pick a variant by a parameter. */
export function mcpImportNoteKey(note: McpImportNote): string {
  const params = note.params ?? {};
  switch (note.code) {
    case "field-reference-invalid":
      return `mcp.importNote.field-reference-invalid.${params.problem === "target" || params.problem === "missing" ? params.problem : "name"}`;
    case "sse-transport":
      return params.suggestedUrl === undefined ? "mcp.importNote.sse-transport" : "mcp.importNote.sse-transport.suggested";
    case "timeout-unit-guessed":
      return `mcp.importNote.timeout-unit-guessed.${params.unit === "milliseconds" ? "milliseconds" : "seconds"}`;
    case "tool-filter-imported":
      return `mcp.importNote.tool-filter-imported.${params.mode === "exclude" ? "exclude" : "include"}`;
    default:
      return `mcp.importNote.${note.code}`;
  }
}

/** The i18n key of an `invalid-config` note's `problem`, with a variant where a parameter is optional. */
export function mcpImportProblemKey(params: Readonly<Record<string, string | number>>): string {
  const problem = String(params.problem ?? "no-command-or-url");
  if (problem === "tool-exposure" && params.tool !== undefined) return "mcp.importProblem.tool-exposure.tool";
  if (problem === "args" && params.index !== undefined) return "mcp.importProblem.args.index";
  return `mcp.importProblem.${problem}`;
}

/** Every `invalid-config` problem the importer's port of the SDK validator names. */
export const MCP_IMPORT_PROBLEM_KEYS = [
  "mcp.importProblem.name",
  "mcp.importProblem.not-an-object",
  "mcp.importProblem.exposure",
  "mcp.importProblem.tool-exposure",
  "mcp.importProblem.tool-exposure.tool",
  "mcp.importProblem.enabled",
  "mcp.importProblem.description",
  "mcp.importProblem.timeout",
  "mcp.importProblem.sse",
  "mcp.importProblem.url",
  "mcp.importProblem.headers",
  "mcp.importProblem.auth",
  "mcp.importProblem.auth-url",
  "mcp.importProblem.oauth",
  "mcp.importProblem.oauth-client-id",
  "mcp.importProblem.oauth-client-secret",
  "mcp.importProblem.callback-port",
  "mcp.importProblem.callback-url",
  "mcp.importProblem.callback-port-mismatch",
  "mcp.importProblem.oauth-scope",
  "mcp.importProblem.oauth-client-name",
  "mcp.importProblem.oauth-client-registration",
  "mcp.importProblem.oauth-client-registration-client",
  "mcp.importProblem.oauth-client-registration-callback",
  "mcp.importProblem.auth-server-metadata-url",
  "mcp.importProblem.args",
  "mcp.importProblem.args.index",
  "mcp.importProblem.env",
  "mcp.importProblem.cwd",
  "mcp.importProblem.no-command-or-url",
] as const;

export function mcpImportNoteSeverity(note: McpImportNote): McpImportNoteSeverity {
  return MCP_IMPORT_NOTE_SEVERITY[note.code] ?? "warning";
}

/**
 * A note as one line of text. Parameters are source text (a field label, an
 * option, a URL), shown with their hidden characters escaped; a note about one
 * server of several names it in front. A field id is shown as the field's
 * label when the server's fields are given.
 */
export function mcpImportNoteText(note: McpImportNote, t: Translate, fields: readonly McpImportField[] = []): string {
  const raw = note.params ?? {};
  const params: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(raw)) params[key] = typeof value === "string" ? revealHiddenCharacters(value) : value;
  if (typeof raw.field === "string" && note.code.startsWith("field-")) {
    const field = fields.find((item) => item.id === raw.field);
    if (field) params.field = revealHiddenCharacters(field.label);
  }
  if (note.code === "invalid-config") params.problem = t(mcpImportProblemKey(raw), params);
  if (note.code === "cli-option-wrong-transport" && (raw.transport === "stdio" || raw.transport === "http")) {
    params.transport = t(`mcp.transport.${raw.transport}`);
  }
  const text = t(mcpImportNoteKey(note), params);
  return typeof params.server === "string" ? t("mcp.importNote.forServer", { server: params.server, note: text }) : text;
}

/**
 * Why a field is asked for. A placeholder has no words of its own: its box
 * shows the paste's text as its placeholder, and `mcpFieldStoredAs()` the text
 * around it.
 */
export const MCP_IMPORT_FIELD_REASON_KEYS: Partial<Record<McpImportField["reason"], string>> = {
  empty: "mcp.importField.reason.empty",
  input: "mcp.importField.reason.input",
  variable: "mcp.importField.reason.variable",
  home: "mcp.importField.reason.home",
  "workspace-basename": "mcp.importField.reason.workspace-basename",
  "unsupported-variable": "mcp.importField.reason.unsupported-variable",
  "client-secret": "mcp.importField.reason.client-secret",
  "registry-header": "mcp.importField.reason.registry-header",
  "registry-variable": "mcp.importField.reason.registry-variable",
};

export const MCP_IMPORT_SOURCE_KEYS: Record<McpImportFormat, string> = {
  url: "mcp.add.source.url",
  "command-line": "mcp.add.source.command-line",
  "pi-mcp-add": "mcp.add.source.pi-mcp-add",
  "claude-mcp-add": "mcp.add.source.claude-mcp-add",
  "claude-mcp-add-json": "mcp.add.source.claude-mcp-add-json",
  "codex-mcp-add": "mcp.add.source.codex-mcp-add",
  "gemini-mcp-add": "mcp.add.source.gemini-mcp-add",
  "vscode-add-mcp": "mcp.add.source.vscode-add-mcp",
  "mcp-servers-json": "mcp.add.source.mcp-servers-json",
  "vscode-json": "mcp.add.source.vscode-json",
  "zed-json": "mcp.add.source.zed-json",
  "opencode-json": "mcp.add.source.opencode-json",
  "server-object": "mcp.add.source.server-object",
  "server-map": "mcp.add.source.server-map",
  "registry-server-json": "mcp.add.source.registry-server-json",
  "cursor-install-link": "mcp.add.source.cursor-install-link",
  "vscode-install-link": "mcp.add.source.vscode-install-link",
  "visual-studio-install-link": "mcp.add.source.visual-studio-install-link",
  "copilot-app-install-link": "mcp.add.source.copilot-app-install-link",
};

// The fetch server the stdio examples add, as an install link carries it: Cursor's
// config without its name, VS Code's (and the links built on it) with it.
const FETCH_CONFIG = JSON.stringify({ command: "uvx", args: ["mcp-server-fetch"] });

const FETCH_NAMED = JSON.stringify({ name: "fetch", command: "uvx", args: ["mcp-server-fetch"] });

/**
 * One example per format the importer reads, shown under the empty paste box
 * with its format's name (`MCP_IMPORT_SOURCE_KEYS`): addresses and commands,
 * other clients' command lines, configs, install links. Each is read as its
 * format with nothing left to fill in, which `mcp-add-helpers.test.mjs` checks,
 * along with a format added to the importer without one here.
 */
export const MCP_ADD_EXAMPLES: readonly { source: McpImportFormat; text: string }[] = [
  { source: "url", text: "https://mcp.example.com/mcp" },
  { source: "command-line", text: "npx -y @modelcontextprotocol/server-everything" },
  { source: "pi-mcp-add", text: "pi mcp add docs --url https://mcp.example.com/mcp" },
  { source: "claude-mcp-add", text: "claude mcp add --transport http docs https://mcp.example.com/mcp" },
  { source: "claude-mcp-add-json", text: `claude mcp add-json docs '{"type":"http","url":"https://mcp.example.com/mcp"}'` },
  { source: "codex-mcp-add", text: "codex mcp add fetch -- uvx mcp-server-fetch" },
  { source: "gemini-mcp-add", text: "gemini mcp add --transport http docs https://mcp.example.com/mcp" },
  { source: "vscode-add-mcp", text: `code --add-mcp '${FETCH_NAMED}'` },
  { source: "mcp-servers-json", text: '{ "mcpServers": { "fetch": { "command": "uvx", "args": ["mcp-server-fetch"] } } }' },
  { source: "vscode-json", text: '{ "servers": { "docs": { "type": "http", "url": "https://mcp.example.com/mcp" } } }' },
  { source: "zed-json", text: '{ "context_servers": { "fetch": { "command": "uvx", "args": ["mcp-server-fetch"] } } }' },
  { source: "opencode-json", text: '{ "mcp": { "docs": { "type": "remote", "url": "https://mcp.example.com/mcp" } } }' },
  { source: "server-object", text: '{ "type": "http", "url": "https://mcp.example.com/mcp" }' },
  { source: "server-map", text: '{ "fetch": { "command": "uvx", "args": ["mcp-server-fetch"] } }' },
  {
    source: "registry-server-json",
    text: '{ "name": "com.example/docs", "version": "1.0.0", "remotes": [{ "type": "streamable-http", "url": "https://mcp.example.com/mcp" }] }',
  },
  { source: "cursor-install-link", text: `cursor://anysphere.cursor-deeplink/mcp/install?name=fetch&config=${btoa(FETCH_CONFIG)}` },
  { source: "vscode-install-link", text: `vscode:mcp/install?${encodeURIComponent(FETCH_NAMED)}` },
  { source: "visual-studio-install-link", text: `vsweb+mcp:/install?${encodeURIComponent(FETCH_NAMED)}` },
  { source: "copilot-app-install-link", text: `ghapp://mcp/install?${encodeURIComponent(FETCH_NAMED)}` },
];
