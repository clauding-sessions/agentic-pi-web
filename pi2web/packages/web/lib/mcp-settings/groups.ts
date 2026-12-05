// Settings › MCP groups: servers by scope, session states, exposure, the empty states, the selection and the
// notices for an unavailable host or an untrusted project.

import type { McpAvailability, McpProjectInfo, McpResponse } from "@pi2web/shared/mcp-api-responses";
import type { McpConfigFileInfo, McpConfigFileProblem, McpScope, McpServerInfo, McpSessionState, McpSessionStatus } from "@pi2web/shared/mcp-api-types";
import { MCP_CODEMODE_SELECTION, mcpServerKey, type McpStateTone } from "./rows";

/** The state word of a session's report in the Status row, when the entry's state came from elsewhere. */
export const MCP_SESSION_STATE_KEYS: Record<McpSessionState, string> = {
  connecting: "mcp.session.state.connecting",
  connected: "mcp.session.state.connected",
  "needs-auth": "mcp.session.state.needs-auth",
  failed: "mcp.session.state.failed",
  disconnected: "mcp.session.state.disconnected",
  conflict: "mcp.session.state.conflict",
  "not-trusted": "mcp.session.state.not-trusted",
};

/** The sentence after it: which session (by its folder) saw what, and when. */
export const MCP_SESSION_SUMMARY_KEYS: Record<McpSessionState, string> = {
  connecting: "mcp.session.summary.connecting",
  connected: "mcp.session.summary.connected",
  "needs-auth": "mcp.session.summary.needs-auth",
  failed: "mcp.session.summary.failed",
  disconnected: "mcp.session.summary.disconnected",
  conflict: "mcp.session.summary.conflict",
  "not-trusted": "mcp.session.summary.not-trusted",
};

const SESSION_STATE_TONES: Record<McpSessionState, McpStateTone> = {
  connecting: "off",
  connected: "on",
  "needs-auth": "warning",
  failed: "error",
  disconnected: "warning",
  conflict: "error",
  "not-trusted": "warning",
};

/** The state line of a session's report: its word and tone; a connection the session closed since is neutral. */
export function mcpSessionStateView(status: Pick<McpSessionStatus, "state" | "closedAt">): { key: string; tone: McpStateTone } {
  if (status.closedAt !== undefined) return { key: "mcp.session.state.closed", tone: "off" };
  return { key: MCP_SESSION_STATE_KEYS[status.state], tone: SESSION_STATE_TONES[status.state] };
}

/** The sentence after the state word: `{path}` and `{time}`, and `{closedTime}` for a connection closed since. */
export function mcpSessionSummaryKey(status: Pick<McpSessionStatus, "state" | "closedAt">): string {
  return status.closedAt !== undefined ? "mcp.session.summary.closed" : MCP_SESSION_SUMMARY_KEYS[status.state];
}

/** How a validated entry's tools reach the model (the SDK's `exposure`, `codemode` by default). */
export const MCP_EXPOSURE_KEYS: Record<NonNullable<McpServerInfo["exposure"]>, string> = {
  codemode: "mcp.exposure.codemode",
  deferred: "mcp.exposure.deferred",
  direct: "mcp.exposure.direct",
  hidden: "mcp.exposure.hidden",
};

/**
 * The exposures a server's Tools row offers, in the order the SDK lists them:
 * the default first, then cheaper to dearer for the model's context, then
 * none at all. An entry still holding the old `codemode-deferred` reads as
 * `codemode` (GET reports the validator's copy), which is what it now means.
 */
export const MCP_EXPOSURE_OPTIONS: readonly NonNullable<McpServerInfo["exposure"]>[] = [
  "codemode",
  "deferred",
  "direct",
  "hidden",
];

/** The same, as a tag beside one tested tool whose `toolExposure` differs from its server's. */
export const MCP_EXPOSURE_SHORT_KEYS: Record<NonNullable<McpServerInfo["exposure"]>, string> = {
  codemode: "mcp.exposureShort.codemode",
  deferred: "mcp.exposureShort.deferred",
  direct: "mcp.exposureShort.direct",
  hidden: "mcp.exposureShort.hidden",
};

/** A file problem other than this one means none of the file's servers is listed. */
export function isBlockingFileProblem(problem: McpConfigFileProblem): boolean {
  return problem.reason !== "auto-enable-codemode-invalid";
}

export interface McpServerGroup {
  scope: McpScope;
  /** Absent when the file was not read: a project the route refused (see the load's `projectError`). */
  file?: McpConfigFileInfo;
  servers: McpServerInfo[];
}

/**
 * The sidebar groups: Project first, as in the other panels, but only with a
 * project; Global always. The project group stays when its file is missing or
 * was not read, so the panel says so instead of hiding where project servers go.
 */
export function mcpServerGroups(data: Pick<McpResponse, "files" | "servers">, hasProject: boolean): McpServerGroup[] {
  const scopes: McpScope[] = hasProject ? ["project", "global"] : ["global"];
  return scopes.map((scope) => {
    const file = data.files.find((info) => info.scope === scope);
    return {
      scope,
      ...(file ? { file } : {}),
      servers: data.servers.filter((server) => server.scope === scope),
    };
  });
}

/** Turned-on and total entries, the `n/m` a group heading shows. */
export function mcpGroupCounts(servers: readonly Pick<McpServerInfo, "enabled">[]): { enabled: number; total: number } {
  return { enabled: servers.filter((server) => server.enabled).length, total: servers.length };
}

/** Why a group lists nothing, when it lists nothing. */
export function mcpGroupEmptyKey(group: McpServerGroup): string | undefined {
  if (group.servers.length > 0) return undefined;
  if (!group.file) return "mcp.group.notListed";
  if (group.file.problems.some(isBlockingFileProblem)) return "mcp.group.fileProblem";
  return "mcp.group.empty";
}

/**
 * What the detail pane says with no row selected: to pick one, or, with
 * nothing listed, that a file problem hides the servers or that there are none.
 */
export function mcpEmptyDetailKey(serverCount: number, files: readonly McpConfigFileInfo[]): string {
  if (serverCount > 0) return "mcp.selectItem";
  return files.some((file) => file.problems.some(isBlockingFileProblem)) ? "mcp.emptyFileProblem" : "mcp.empty";
}

/**
 * The row to select after a load: the remembered one while it still exists,
 * else the first server (the project's first), else none, which shows the
 * empty state. Code mode is always there.
 */
export function pickMcpSelection(groups: readonly McpServerGroup[], current: string | null): string | null {
  const keys = groups.flatMap((group) => group.servers.map(mcpServerKey));
  if (current === MCP_CODEMODE_SELECTION || (current !== null && keys.includes(current))) return current;
  return keys[0] ?? null;
}

export interface McpNoticeText {
  key: string;
  params?: Record<string, string>;
}

/** Why no session connects any server: MCP is off, with the reason the route gave. */
export function mcpUnavailableNotice(mcp: McpAvailability): McpNoticeText | undefined {
  if (mcp.available) return undefined;
  if (mcp.reason === "builtin-disabled") {
    return mcp.settingsPath
      ? { key: "mcp.unavailable.builtin-disabled", params: { path: mcp.settingsPath } }
      : { key: "mcp.unavailable.builtin-disabled-unknown" };
  }
  return { key: mcp.reason === "operator-disabled" ? "mcp.unavailable.operator-disabled" : "mcp.unavailable.internals-unavailable" };
}

export type McpTrustNotice =
  /** The project servers do not connect; the trust notice, with Trust where `mcpProjectTrustable()` says so. */
  | (McpNoticeText & { kind: "untrusted" })
  /** They connect because an ancestor is trusted, which every folder under it shares. */
  | (McpNoticeText & { kind: "inherited" });

/**
 * What the panel says about the project's trust, only when the project has a
 * `.pi/mcp.json` (or a problem with one), since that is all trust changes here:
 * that its servers do not connect, naming the folder an inherited `false` was
 * recorded for, or that they connect through an ancestor's trust. The trust
 * dialog never opens for a folder trusted through a parent, so this is where
 * that trust is visible.
 *
 * Nothing is said for a folder that requires no trust, unless a decision
 * marks it untrusted: the reader lists a `.pi/mcp.json` that is a dangling
 * link, while the SDK's `existsSync` follows it, finds nothing, and so has
 * nothing to trust (`POST /api/project-trust` answers `trust-not-required`).
 * The footer's file problem explains that file instead.
 */
export function mcpTrustNotice(project: McpProjectInfo | undefined, projectFile: McpConfigFileInfo | undefined): McpTrustNotice | undefined {
  if (!project || !projectFile || (!projectFile.exists && projectFile.problems.length === 0)) return undefined;
  const { trust } = project;
  if (!trust) return { kind: "untrusted", key: "mcp.trust.unreadable" };
  if (!trust.requiresTrust && trust.decision !== false) return undefined;
  if (trust.decision === true) {
    return trust.inherited && trust.decisionPath
      ? { kind: "inherited", key: "mcp.trust.trustedThrough", params: { path: trust.decisionPath } }
      : undefined;
  }
  if (trust.decision === false && trust.inherited && trust.decisionPath) {
    return { kind: "untrusted", key: "mcp.trust.untrustedThrough", params: { path: trust.decisionPath } };
  }
  return { kind: "untrusted", key: "mcp.trust.untrusted" };
}

/**
 * Whether the untrusted notice offers Trust: only while the folder requires
 * trust and is not trusted, as the trust dialog and `POST /api/project-trust`
 * see it. Not for an unreadable `trust.json` (trusting would fail the same
 * way, and whether the folder needs trust is unknown), nor for an explicit
 * `false` on a folder that no longer requires trust (a dangling `.pi/mcp.json`
 * link), where POST answers `trust-not-required`.
 */
export function mcpProjectTrustable(project: McpProjectInfo | undefined): boolean {
  const trust = project?.trust;
  return trust !== undefined && trust.requiresTrust && !trust.trusted;
}

/** Every file problem, the global file's first, for the footer. */
export function mcpFileProblems(files: readonly McpConfigFileInfo[]): { file: McpConfigFileInfo; problem: McpConfigFileProblem }[] {
  return [...files]
    .sort((a, b) => (a.scope === b.scope ? 0 : a.scope === "global" ? -1 : 1))
    .flatMap((file) => file.problems.map((problem) => ({ file, problem })));
}
