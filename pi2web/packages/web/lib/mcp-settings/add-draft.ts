// The add pane of Settings › MCP (components/McpAddServer.tsx): its draft and what a paste turns it into. Nothing in
// lib/mcp-settings/add-*.ts sends anything; postMcpAction() does, with mcpAddRequest()'s body.

import type { McpScope } from "@pi2web/shared/mcp-api-types";
import { parseMcpImport } from "@pi2web/shared/mcp-import";

/** What the user has typed into the add pane; the panel keeps it while another row is shown. */
export interface McpAddDraft {
  text: string;
  /** "Enable pi mcp syntax": JSON values keep `${VAR}`, `$$` and `!command` as written. */
  rawPi: boolean;
  /** Which of the paste's servers, in the importer's order. */
  server: number;
  /** The name typed, or undefined for the importer's. */
  name?: string;
  /** Field values typed, by field id. */
  values: Record<string, string>;
  /** Fields answered with a host variable instead: the variable's name as typed, by field id. */
  references: Record<string, string>;
  /** The paste's own literal secrets read from a host variable instead: the variable's name as typed, by label (`headers.Authorization`). */
  secretReferences: Record<string, string>;
  /** The scope picked, or undefined for the default (the paste's own hint where it may go, else global). */
  scope?: McpScope;
}

export const EMPTY_MCP_ADD_DRAFT: McpAddDraft = { text: "", rawPi: false, server: 0, values: {}, references: {}, secretReferences: {} };

/**
 * What the values typed into the draft were typed for: the picked server's
 * format, its name as the paste spells it, and where it connects (the URL, or
 * the command and its arguments, placeholders as pasted). Undefined when the
 * text holds no server.
 */
function mcpAddServerIdentity(text: string, rawPi: boolean, index: number): string | undefined {
  const parsed = parseMcpImport(text, { rawPi });
  if (!parsed.ok) return undefined;
  const server = parsed.servers[Math.min(index, parsed.servers.length - 1)];
  const { config } = server;
  const target = "url" in config ? ["url", config.url] : ["command", config.command, config.args ?? []];
  return JSON.stringify([server.source, server.originalName ?? server.name, target]);
}

/**
 * The draft with its text (or how it is read) changed. What was typed for the
 * paste before (the name, the values, the variables, the server picked)
 * stays only while the picked server is still the same one, connecting to the
 * same place: a password typed for one server must never be sent to the next
 * paste's URL because its field happens to have the same id
 * (`headers.Authorization`).
 */
export function mcpAddDraftWithPaste(draft: McpAddDraft, paste: { text?: string; rawPi?: boolean }): McpAddDraft {
  const next = { ...draft, ...paste };
  const before = mcpAddServerIdentity(draft.text, draft.rawPi, draft.server);
  if (before !== undefined && before === mcpAddServerIdentity(next.text, next.rawPi, draft.server)) return next;
  const reset: McpAddDraft = { ...next, server: 0, values: {}, references: {}, secretReferences: {} };
  delete reset.name;
  return reset;
}

/**
 * Whether the "Enable pi mcp syntax" toggle changes how the paste is read: the
 * importer takes some server as pi syntax with it and not without. Asking the
 * importer keeps this in step with it (VS Code, Zed, opencode and registry
 * JSON are always other clients' syntax, and `pi mcp add` always pi's).
 */
export function mcpAddOffersRawPi(text: string): boolean {
  const raw = parseMcpImport(text, { rawPi: true });
  if (!raw.ok) return false;
  const plain = parseMcpImport(text, { rawPi: false });
  return raw.servers.some((server, index) => server.rawPi && !(plain.ok && plain.servers[index]?.rawPi));
}
