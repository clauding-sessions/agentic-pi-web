// Settings › MCP rows (components/McpConfig.tsx): the state each server row shows, its label, detail, badge and tone.
// Every state is derived from the files GET /api/mcp read, refined by a server's last known status (a Test or an
// open session) where the file lets it connect. The requests are in lib/api/mcp.ts.

import type { McpProjectInfo, McpResponse } from "@pi2web/shared/mcp-api-responses";
import type { McpServerInfo, McpServerStatus } from "@pi2web/shared/mcp-api-types";

/** The sidebar selection of the Code mode row; a server's key always holds a NUL. */
export const MCP_CODEMODE_SELECTION = "codemode";

/** A server's sidebar selection: its scope and name, which are unique within one listing. */
export function mcpServerKey(server: Pick<McpServerInfo, "scope" | "name">): string {
  return `${server.scope}\0${server.name}`;
}

/**
 * What a row says about an entry, most important first. From the file: an
 * entry pi refuses, one Pi Web refuses because it references P2W_PASSWORD,
 * one turned off in the file, a project entry of a project whose servers may
 * not be read, a global entry the trusted project's entry of the same name
 * replaces or overrides, and MCP being off on this server. Only an entry the file lets
 * connect then shows its last known status (`mcpStatusRowState()`), from the
 * last Test of the entry as the file holds it now or from what an open
 * session reported since: `connected`, `needs-auth`, `failed`, and from a
 * session also `connecting`, `disconnected` (a connection that was ready
 * dropped) and `conflict` (another extension holds the name). `on` means only
 * that a session would connect it; nothing says whether one did.
 */
export type McpServerRowState =
  | "invalid"
  | "web-password"
  | "disabled"
  | "not-trusted"
  | "replaced"
  | "overridden"
  | "mcp-off"
  | "connected"
  | "needs-auth"
  | "failed"
  | "connecting"
  | "disconnected"
  | "conflict"
  | "on";

export const MCP_SERVER_ROW_STATES: readonly McpServerRowState[] = [
  "invalid",
  "web-password",
  "disabled",
  "not-trusted",
  "replaced",
  "overridden",
  "mcp-off",
  "connected",
  "needs-auth",
  "failed",
  "connecting",
  "disconnected",
  "conflict",
  "on",
];

export interface McpRowContext {
  /** MCP is available on this Pi Web server (not turned off by the operator or a setting). */
  mcpAvailable: boolean;
  /** A session may read the project's `.pi/mcp.json` (see `mcpProjectServersLoad()`). */
  projectServersLoad: boolean;
}

/**
 * Whether sessions read the project's `.pi/mcp.json`: only while a decision,
 * exact or inherited, trusts the folder, as the MCP host's
 * `mayReadProjectConfigNow()` decides on every prompt. Not `trust.trusted`,
 * which is true for a folder that requires no trust (without a saved
 * `false`); that folder has no
 * `.pi/mcp.json`, and one that appeared after the status was read is not read
 * without a decision. An unreadable trust store counts as untrusted.
 */
export function mcpProjectServersLoad(project: McpProjectInfo | undefined): boolean {
  return project?.trust?.decision === true;
}

export function mcpRowContext(data: Pick<McpResponse, "mcp" | "project">): McpRowContext {
  return { mcpAvailable: data.mcp.available, projectServersLoad: mcpProjectServersLoad(data.project) };
}

/**
 * The row state a last known status gives an entry the file lets connect. Two
 * session reports say nothing about now, so the entry reads `on` and its
 * Status row says what that session saw: a connection the session closed
 * since (it went idle or ended), and a project the session found untrusted,
 * an older trust than the listing, which says sessions read the project now.
 */
export function mcpStatusRowState(status: McpServerStatus): McpServerRowState {
  if (status.origin === "test") return status.state;
  return status.closedAt !== undefined || status.state === "not-trusted" ? "on" : status.state;
}

export function mcpServerRowState(server: McpServerInfo, context: McpRowContext): McpServerRowState {
  if (server.invalidError !== undefined) return "invalid";
  if (server.webPasswordField) return "web-password";
  if (!server.enabled) return "disabled";
  if (server.scope === "project" && !context.projectServersLoad) return "not-trusted";
  // The project's entry replaces this one, or its override changes it, only where it is read.
  if (server.scope === "global" && server.shadowedByProject && context.projectServersLoad) return "replaced";
  if (server.scope === "global" && server.overriddenByProject && context.projectServersLoad) return "overridden";
  if (!context.mcpAvailable) return "mcp-off";
  return server.status ? mcpStatusRowState(server.status) : "on";
}

/** The full state text, for the row's accessible name and the detail pane. */
export const MCP_ROW_STATE_LABEL_KEYS: Record<McpServerRowState, string> = {
  invalid: "mcp.state.invalid",
  "web-password": "mcp.state.web-password",
  disabled: "mcp.state.disabled",
  "not-trusted": "mcp.state.not-trusted",
  replaced: "mcp.state.replaced",
  overridden: "mcp.state.overridden",
  "mcp-off": "mcp.state.mcp-off",
  connected: "mcp.state.connected",
  "needs-auth": "mcp.state.needs-auth",
  failed: "mcp.state.failed",
  connecting: "mcp.state.connecting",
  disconnected: "mcp.state.disconnected",
  conflict: "mcp.state.conflict",
  on: "mcp.state.on",
};

/** The labels that say where a state was seen, for a state an open session reported rather than a test. */
export const MCP_SESSION_ROW_STATE_LABEL_KEYS: Partial<Record<McpServerRowState, string>> = {
  connected: "mcp.state.session.connected",
  failed: "mcp.state.session.failed",
};

/** A row's full state text: in a session's words when an open session reported it. */
export function mcpRowStateLabelKey(state: McpServerRowState, status: McpServerStatus | undefined): string {
  return (status?.origin === "session" ? MCP_SESSION_ROW_STATE_LABEL_KEYS[state] : undefined) ?? MCP_ROW_STATE_LABEL_KEYS[state];
}

/**
 * The sentence after a server's status lines in its pane, only where neither
 * the state's label nor those lines say it: what happens next for a dropped
 * connection, what to do about a taken name. None for `invalid` and
 * `web-password`, which the pane words with the reason itself, none for
 * `connected`, `needs-auth`, `failed` and `connecting`, whose status lines say
 * where and when they were seen, and none for the states that say why the
 * entry does not connect in their label (`disabled`, `not-trusted`,
 * `replaced`, `overridden`, `mcp-off`; MCP off is also said above the list).
 */
export const MCP_ROW_STATE_DETAIL_KEYS: Partial<Record<McpServerRowState, string>> = {
  disconnected: "mcp.stateDetail.disconnected",
  conflict: "mcp.stateDetail.conflict",
};

export function mcpRowStateDetailKey(state: McpServerRowState): string | undefined {
  return MCP_ROW_STATE_DETAIL_KEYS[state];
}

/**
 * The short text a row shows beside the name, so a state is never told by the
 * dot's color alone. None for `on` and `connected`, which need nothing done,
 * and none for `mcp-off`, which the banner above the list says once for every
 * row.
 */
export const MCP_ROW_STATE_BADGE_KEYS: Partial<Record<McpServerRowState, string>> = {
  invalid: "mcp.stateShort.invalid",
  "web-password": "mcp.stateShort.web-password",
  disabled: "mcp.stateShort.disabled",
  "not-trusted": "mcp.stateShort.not-trusted",
  replaced: "mcp.stateShort.replaced",
  overridden: "mcp.stateShort.overridden",
  "needs-auth": "mcp.stateShort.needs-auth",
  failed: "mcp.stateShort.failed",
  connecting: "mcp.stateShort.connecting",
  disconnected: "mcp.stateShort.disconnected",
  conflict: "mcp.stateShort.conflict",
};

export type McpStateTone = "on" | "off" | "warning" | "error";

/** How a state is colored: the dot, and the state text in the detail pane. */
export function mcpRowStateTone(state: McpServerRowState): McpStateTone {
  if (state === "on" || state === "connected") return "on";
  if (state === "invalid" || state === "web-password" || state === "failed" || state === "conflict") return "error";
  if (state === "not-trusted" || state === "needs-auth" || state === "disconnected") return "warning";
  return "off";
}

/** `ConfigStatusDot` props for a tone: the accent for on, dim for off, else a warning or error color. */
export function mcpStatusDot(tone: McpStateTone): { active?: boolean; color?: string } {
  if (tone === "on") return { active: true };
  if (tone === "off") return { active: false };
  return { color: tone === "error" ? "#ef4444" : "#f59e0b" };
}

/** When a status was written: a test's end, or a session's report, or its closing of that connection. */
export function mcpStatusTime(status: McpServerStatus): number {
  return status.origin === "test" ? status.testedAt : status.closedAt ?? status.updatedAt;
}

/**
 * A status's time in the Status row: the time of day, with the date when
 * it was not today. Records last as long as the server process, and a session
 * that connected a server yesterday must not read like one that did a minute ago.
 */
export function mcpStatusTimeText(time: number, locale: string, now: number = Date.now()): string {
  const date = new Date(time);
  const today = new Date(now);
  const sameDay = date.getFullYear() === today.getFullYear()
    && date.getMonth() === today.getMonth()
    && date.getDate() === today.getDate();
  return sameDay
    ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
}
