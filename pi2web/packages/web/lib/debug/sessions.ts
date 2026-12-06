// The server's sessions in the debug panel, grouped like the sidebar: by project, subagents under their parent.

import type { DebugSessionSummary } from "@/lib/debug/debug-types";
import { projectNameOf } from "@/lib/session-tree/families";
import type { SessionInfo } from "@/lib/types";
import { workspaceKeyOf } from "@/lib/navigation/workspace-memory";
import type { Translate } from "@/lib/i18n/types";
import { DEBUG_SESSION_STATE_KEYS, formatShortDebugDuration, shortDebugId } from "./format";

export interface DebugSessionRow {
  id: string;
  /** 1: a subagent under its family's root. */
  depth: 0 | 1;
  info: SessionInfo | null;
  /** Null for a placeholder: a root the server holds nothing for, shown for its subagents. */
  summary: DebugSessionSummary | null;
  /** The session the panel shows (its card has the details). */
  current: boolean;
  placeholder: boolean;
}

export interface DebugSessionGroup {
  key: string;
  /** The project's folder name; null for the sessions the session list does not have. */
  name: string | null;
  rows: DebugSessionRow[];
}

const MAX_FAMILY_DEPTH = 32;

const UNLISTED_GROUP_KEY = "\u0000unlisted";

/** Last activity; an unparsable time sorts as the oldest. */
function modifiedAt(info: SessionInfo): number {
  const at = Date.parse(info.modified);
  return Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
}

/** Newest first, without subtracting infinities (NaN). */
function newestFirst(a: number, b: number): number {
  return a === b ? 0 : b > a ? 1 : -1;
}

/**
 * The sessions the server holds something for, grouped like the sidebar: by project, each family
 * under its root (subagents one level in, newest first), the chat's family and its project first,
 * then by the roots' last activity. Sessions the list does not have go last, by short id, unless
 * the chat's own session is one of them. The chat's session gets a row only when the server holds
 * something for it or its family.
 */
export function groupDebugSessions(
  summaries: readonly DebugSessionSummary[],
  byId: ReadonlyMap<string, SessionInfo>,
  currentId: string | null,
): DebugSessionGroup[] {
  // Up the subagent parents while the list has them. Parents that loop make no family: each member
  // stands as its own root, so no session gets two rows.
  const rootOf = (info: SessionInfo): SessionInfo => {
    let node = info;
    const seen = new Set([info.id]);
    for (let step = 0; step < MAX_FAMILY_DEPTH; step++) {
      const relation = node.relation;
      if (relation?.kind !== "subagent") break;
      const parent = byId.get(relation.parentSessionId);
      if (!parent) break;
      if (seen.has(parent.id)) return info;
      seen.add(parent.id);
      node = parent;
    }
    return node;
  };

  interface Family {
    root: SessionInfo;
    summary: DebugSessionSummary | null;
    subagents: { info: SessionInfo; summary: DebugSessionSummary }[];
  }
  const families = new Map<string, Family>();
  const unlisted: DebugSessionSummary[] = [];
  for (const summary of summaries) {
    const info = byId.get(summary.sessionId);
    if (!info) {
      unlisted.push(summary);
      continue;
    }
    const root = rootOf(info);
    let family = families.get(root.id);
    if (!family) {
      family = { root, summary: null, subagents: [] };
      families.set(root.id, family);
    }
    if (root.id === info.id) family.summary = summary;
    else family.subagents.push({ info, summary });
  }

  const currentInfo = currentId === null ? undefined : byId.get(currentId);
  const currentRootId = currentInfo ? rootOf(currentInfo).id : null;
  const byNewest = (a: Family, b: Family) => newestFirst(modifiedAt(a.root), modifiedAt(b.root));
  const currentFirst = (a: Family, b: Family) => Number(b.root.id === currentRootId) - Number(a.root.id === currentRootId);

  const projects = new Map<string, { key: string; name: string; families: Family[] }>();
  for (const family of families.values()) {
    const key = workspaceKeyOf(family.root);
    let project = projects.get(key);
    if (!project) {
      project = { key, name: projectNameOf(family.root.projectRoot ?? family.root.cwd), families: [] };
      projects.set(key, project);
    }
    project.families.push(family);
  }
  const newestIn = (project: { families: Family[] }) => Math.max(...project.families.map((family) => modifiedAt(family.root)));
  const holdsCurrent = (project: { families: Family[] }) => project.families.some((family) => family.root.id === currentRootId);
  const ordered = [...projects.values()].sort((a, b) => Number(holdsCurrent(b)) - Number(holdsCurrent(a)) || newestFirst(newestIn(a), newestIn(b)));

  const groups: DebugSessionGroup[] = ordered.map((project) => {
    const rows: DebugSessionRow[] = [];
    for (const family of [...project.families].sort(byNewest).sort(currentFirst)) {
      rows.push({
        id: family.root.id,
        depth: 0,
        info: family.root,
        summary: family.summary,
        current: family.root.id === currentId,
        placeholder: family.summary === null,
      });
      const subagents = [...family.subagents].sort((a, b) => newestFirst(modifiedAt(a.info), modifiedAt(b.info)));
      for (const { info, summary } of subagents) {
        rows.push({ id: info.id, depth: 1, info, summary, current: info.id === currentId, placeholder: false });
      }
    }
    return { key: project.key, name: project.name, rows };
  });

  if (unlisted.length > 0) {
    const currentUnlisted = currentId !== null && !currentInfo && unlisted.some((summary) => summary.sessionId === currentId);
    // By short id, then the full id: never the server's registry order, which moves a session to
    // the end each time its stream reconnects.
    const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const rows = [...unlisted]
      .sort((a, b) => Number(b.sessionId === currentId) - Number(a.sessionId === currentId)
        || compareIds(shortDebugId(a.sessionId), shortDebugId(b.sessionId))
        || compareIds(a.sessionId, b.sessionId))
      .map((summary): DebugSessionRow => ({
        id: summary.sessionId,
        depth: 0,
        info: null,
        summary,
        current: summary.sessionId === currentId,
        placeholder: false,
      }));
    const group = { key: UNLISTED_GROUP_KEY, name: null, rows };
    if (currentUnlisted) groups.unshift(group);
    else groups.push(group);
  }
  return groups;
}

/** A session row's tooltip: "a1b2c3d4 · alive · running · 2 event streams · idle check in 8m · started 2×". */
export function debugSessionTitle(summary: DebugSessionSummary, idleInMs: number | null, t: Translate): string {
  const parts = [
    summary.subagent ? t("debug.overlay.subagentId", { id: shortDebugId(summary.sessionId) }) : shortDebugId(summary.sessionId),
    t(DEBUG_SESSION_STATE_KEYS[summary.state] ?? DEBUG_SESSION_STATE_KEYS.none),
  ];
  if (summary.running) parts.push(t("debug.overlay.running"));
  if (summary.awaitingInput) parts.push(t("debug.overlay.awaiting"));
  if (summary.eventStreams > 0) parts.push(t("debug.overlay.streams", { count: summary.eventStreams }));
  if (summary.providers > 0) parts.push(t("debug.overlay.providers", { count: summary.providers }));
  if (idleInMs !== null) {
    parts.push(t(summary.forcedByStop ? "debug.overlay.closesIn" : "debug.overlay.idle", { time: formatShortDebugDuration(idleInMs, t) }));
  }
  if (summary.starts > 1) parts.push(t("debug.overlay.starts", { count: summary.starts }));
  return parts.join(" · ");
}
