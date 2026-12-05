import type { McpServerConfig } from "./mcp-types.ts";

// The paste importer's results (`mcp-import.ts`): where a server came from,
// the notes the importer writes, the fields a server still needs, and the
// imported server itself. The importer's parts are all pure, so they run in
// the browser preview and in the server's re-parse alike:
//   types · values (another client's value syntax) · draft · encode (draft →
//   pi entry) · names · validate (the SDK's validator) · json · cli · links

/** Where a pasted server came from. */
export type McpImportFormat =
  | "url"
  | "command-line"
  | "pi-mcp-add"
  | "claude-mcp-add"
  | "claude-mcp-add-json"
  | "codex-mcp-add"
  | "gemini-mcp-add"
  | "vscode-add-mcp"
  | "mcp-servers-json"
  | "vscode-json"
  | "zed-json"
  | "opencode-json"
  | "server-object"
  | "server-map"
  | "registry-server-json"
  | "cursor-install-link"
  | "vscode-install-link"
  | "visual-studio-install-link"
  | "copilot-app-install-link";

/**
 * Every note the importer writes, with how much it matters. Notes carry a code
 * and parameters, never a sentence; the panel renders them through i18n.
 */
export const MCP_IMPORT_NOTE_SEVERITY = {
  // The paste as a whole could not be imported.
  "empty-input": "error",
  "unrecognized-input": "error",
  "invalid-json": "error",
  "no-servers-found": "error",
  "shell-operator": "error",
  "shell-command-substitution": "error",
  "shell-multiple-commands": "error",
  "shell-unterminated-quote": "error",
  "shell-parameter": "error",
  "shell-expansion": "error",
  "unsupported-url-scheme": "error",
  "github-repo-link": "error",
  "github-mcp-page": "error",
  "github-page": "error",
  "by-name-link": "error",
  "badge-image": "error",
  "install-link-invalid": "error",
  "claude-desktop-import": "error",
  "cli-unsupported": "error",
  "cli-usage": "error",
  "cli-unknown-option": "error",
  "cli-option-needs-value": "error",
  "cli-option-wrong-transport": "error",
  "cli-invalid-pair": "error",
  "cli-not-a-server": "error",
  "pi-help": "error",
  // A value left to fill in (`fillMcpImportFields`).
  "field-required": "error",
  "field-invalid-option": "error",
  "field-reference-invalid": "error",
  // One server could not be imported (top-level notes name it with `server`).
  "sse-transport": "error",
  "websocket-transport": "error",
  "unsupported-transport": "error",
  "ambiguous-command-and-url": "error",
  "no-command-or-url": "error",
  "zed-extension-server": "error",
  "registry-packages-unsupported": "error",
  "invalid-config": "error",
  // The server was imported, with something to check.
  "dropped-key": "warning",
  "variable-unsupported-here": "warning",
  "variable-fallback-dropped": "warning",
  "bare-dollar-literal": "warning",
  "header-env-reference": "warning",
  "client-secret-env-reference": "warning",
  "shell-command-value": "warning",
  "shell-variable": "warning",
  "unsupported-variable": "warning",
  "input-undefined": "warning",
  "input-command-unsupported": "warning",
  "timeout-clamped": "warning",
  "timeout-dropped": "warning",
  "timeout-unit-guessed": "warning",
  "env-null-dropped": "warning",
  "oauth-option-dropped": "warning",
  "oauth-disable-unsupported": "warning",
  "callback-url-dropped": "warning",
  "callback-port-dropped": "warning",
  "invalid-exposure-dropped": "warning",
  "tool-filter-imported": "warning",
  "transport-guessed": "warning",
  "insecure-http": "warning",
  "literal-secret": "warning",
  "cli-option-ignored": "warning",
  "cli-option-as-arg": "warning",
  "cli-extra-arguments": "warning",
  "mcp-remote-bridge": "warning",
  "looks-like-pi-config": "warning",
  "workspace-folder-relative": "warning",
  "home-variable-translated": "warning",
  "name-taken": "warning",
  // Informational: what the importer changed so pi reads the same thing.
  "escaped-value": "info",
  "variable-translated": "info",
  "home-translated": "info",
  "timeout-converted": "info",
  "env-value-stringified": "info",
  "empty-authorization-dropped": "info",
  "imported-disabled": "info",
  "name-derived": "info",
  "name-sanitized": "info",
  "name-deduplicated": "info",
  "command-split": "info",
  "transport-assumed-http": "info",
  "scheme-assumed": "info",
  "client-secret-prompt": "info",
  "userinfo-moved-to-header": "info",
} as const;

export type McpImportNoteCode = keyof typeof MCP_IMPORT_NOTE_SEVERITY;

export type McpImportNoteSeverity = (typeof MCP_IMPORT_NOTE_SEVERITY)[McpImportNoteCode];

export const MCP_IMPORT_NOTE_CODES = Object.keys(MCP_IMPORT_NOTE_SEVERITY) as McpImportNoteCode[];

export interface McpImportNote {
  code: McpImportNoteCode;
  params?: Record<string, string | number>;
}

/** A config value a field fills in. */
export type McpImportPath =
  | ["command"]
  | ["args", number]
  | ["cwd"]
  | ["url"]
  | ["env", string]
  | ["headers", string]
  | ["oauth", "clientId" | "clientSecret" | "clientName" | "callbackUrl" | "scope" | "authServerMetadataUrl"];

/** One config value built from fixed text and fields. */
export interface McpImportTarget {
  path: McpImportPath;
  /** Strings are final (already escaped where pi resolves the value); `{ field }` is a field's value. */
  parts: (string | { field: string })[];
  /** Encode field values with `encodeURIComponent` (a placeholder inside a URL's query or path). */
  encoding?: "uri-component";
}

export type McpImportFieldReason =
  | "placeholder"
  | "placeholder-path"
  | "empty"
  | "input"
  | "variable"
  | "home"
  | "workspace-basename"
  | "unsupported-variable"
  | "client-secret"
  | "registry-header"
  | "registry-variable";

/** A value the paste did not supply and the user has to type. */
export interface McpImportField {
  /** Unique within the server; `fillMcpImportFields` takes values keyed by it. */
  id: string;
  kind: "password" | "text" | "select";
  reason: McpImportFieldReason;
  /** What the value is called where it comes from: an env or header name, a variable, an input id. */
  label: string;
  /** Text the source itself gives (a VS Code input or a registry header description), shown as is. */
  description?: string;
  /** The placeholder text found in the paste (`YOUR_GITHUB_PAT`, `${input:token}`). */
  placeholder?: string;
  defaultValue?: string;
  options?: string[];
  /** Left blank, the value it belongs to is removed (an `Authorization` header: pi then signs in with OAuth). */
  optional?: boolean;
  targets: McpImportTarget[];
}

export interface McpImportServer {
  /** Sanitized to `[A-Za-z0-9_-]` and unique within the paste. */
  name: string;
  /** The name as the source spelled it, when sanitizing changed it (a registry's full name, `My Server!`). */
  originalName?: string;
  /** A fresh pi config built from known keys only; fields still hold their placeholder text. */
  config: McpServerConfig;
  fields: McpImportField[];
  notes: McpImportNote[];
  source: McpImportFormat;
  /** True when values were taken as pi syntax (`pi mcp add`, or the "this is a pi config" toggle). */
  rawPi: boolean;
  /** The scope the source asked for (`pi mcp add -l`, `--scope user|project`); the panel decides. */
  scopeHint?: "global" | "project";
}

export type McpImportResult =
  | { ok: true; servers: McpImportServer[]; notes: McpImportNote[] }
  | { ok: false; notes: McpImportNote[] };

export interface McpImportOptions {
  /** Treat JSON values as pi syntax: keep `${VAR}`, `$$` and `!command` as written. */
  rawPi?: boolean;
  /** Names already in use, so derived names avoid them. */
  takenNames?: Iterable<string>;
}
