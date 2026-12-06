// Session families in the sidebar tree: their flags (pinned, archived), times, status counts, project and expansion.

import type { SessionFamily } from "../sessions/session-family";
import { type SessionUiFamilyState, type SessionUiState, storedProjectName } from "@pi2web/shared/ui-state";
import { workspaceKeyOf } from "../navigation/workspace-memory";
import { parseRemotePath } from "@pi2web/shared/remote-ids";
import type { SessionTreeInput, SidebarDevice, SidebarFamilyStatus, SidebarProject } from "./types";

export type FamilyFlagsInput = Pick<SessionTreeInput, "uiState" | "runningIds" | "awaitingIds" | "disconnectedIds" | "unreadIds" | "selectedSessionId">;

export function familyEntry(state: SessionUiState, rootId: string): SessionUiFamilyState | undefined {
  // Session ids such as "constructor" must not resolve to Object.prototype members.
  return Object.hasOwn(state.sessions, rootId) ? state.sessions[rootId] : undefined;
}

export function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Time value for ordering: newest first, unparsable dates last. */
export function timeOf(value: string): number {
  const time = Date.parse(value);
  return Number.isNaN(time) ? -Infinity : time;
}

/** Descending comparison that is safe for ±Infinity (a - b would give NaN). */
export function compareDesc(a: number, b: number): number {
  return a === b ? 0 : a > b ? -1 : 1;
}

export function familyIds(family: SessionFamily): string[] {
  return [family.root.id, ...family.subagents.map((session) => session.id)];
}

export function anyMemberIn(family: SessionFamily, ids: ReadonlySet<string>): boolean {
  if (ids.size === 0) return false;
  return ids.has(family.root.id) || family.subagents.some((session) => ids.has(session.id));
}

function isMember(family: SessionFamily, sessionId: string | null): boolean {
  if (!sessionId) return false;
  return family.root.id === sessionId || family.subagents.some((session) => session.id === sessionId);
}

/**
 * archivedAt set AND no family member running AND (root.detailsPending OR
 * archivedAt >= Date.parse(root.modified)). A summary row (detailsPending)
 * carries only stat metadata, so its time is not trusted to un-archive; an
 * unparsable root.modified likewise keeps the family archived.
 */
export function isFamilyArchived(family: SessionFamily, state: SessionUiState, runningIds: ReadonlySet<string>): boolean {
  const archivedAt = finiteNumber(familyEntry(state, family.root.id)?.archivedAt);
  if (archivedAt === null) return false;
  if (anyMemberIn(family, runningIds)) return false;
  if (family.root.detailsPending) return true;
  const modified = Date.parse(family.root.modified);
  return Number.isNaN(modified) || archivedAt >= modified;
}

/** pinnedAt set AND not isFamilyArchived. */
export function isFamilyPinned(family: SessionFamily, state: SessionUiState, runningIds: ReadonlySet<string>): boolean {
  return finiteNumber(familyEntry(state, family.root.id)?.pinnedAt) !== null
    && !isFamilyArchived(family, state, runningIds);
}

/** Last path segment of a project root, for "/" and "\\" paths alike. */
export function projectNameOf(root: string): string {
  const trimmed = root.replace(/[\\/]+$/, "");
  // "/" (or "\\", "//") is a filesystem root: show it as is.
  if (!trimmed) return root.charAt(0);
  const separator = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return trimmed.slice(separator + 1);
}

/** Explicit choice wins; by default the current and pinned projects are open. */
export function isGroupExpanded(project: SidebarProject, groupExpansion: Readonly<Record<string, boolean>>): boolean {
  if (Object.hasOwn(groupExpansion, project.key)) {
    const choice = groupExpansion[project.key];
    if (typeof choice === "boolean") return choice;
  }
  return project.current || project.pinned;
}

/**
 * The groups kept open for the page once `outgoing`, the project that was
 * current, no longer is (`outgoing` as the new model has it). A group open
 * only by the "current" default would fold up at once: picking a session in
 * another group would move every row below it, the clicked one included,
 * from under the pointer. It stays open for the page's life instead, never
 * as a saved choice: saved, every project ever visited would come back open
 * after a reload. Returns `keptOpen` itself when nothing changes: an explicit
 * choice in `groupExpansion` (the saved ones), a group already kept open, a
 * pinned project (open by default anyway), a project still current, or one
 * without a group any more.
 */
export function keepOutgoingGroupOpen(
  keptOpen: ReadonlySet<string>,
  groupExpansion: Readonly<Record<string, boolean>>,
  outgoing: SidebarProject | undefined,
): ReadonlySet<string> {
  if (!outgoing || outgoing.current || outgoing.pinned) return keptOpen;
  if (keptOpen.has(outgoing.key) || Object.hasOwn(groupExpansion, outgoing.key)) return keptOpen;
  return new Set(keptOpen).add(outgoing.key);
}

/**
 * What the tree shows and every toggle reads: the saved choices over the
 * groups kept open for the page (keepOutgoingGroupOpen). Returns
 * `groupExpansion` itself while none is kept open. Never saved: only
 * explicit choices are.
 */
export function effectiveGroupExpansion(
  groupExpansion: Readonly<Record<string, boolean>>,
  keptOpen: ReadonlySet<string>,
): Readonly<Record<string, boolean>> {
  if (keptOpen.size === 0) return groupExpansion;
  // fromEntries defines own properties, so no key can reach the prototype.
  return Object.fromEntries([
    ...[...keptOpen].filter((key) => !Object.hasOwn(groupExpansion, key)).map((key) => [key, true] as const),
    ...Object.entries(groupExpansion),
  ]);
}

/**
 * `keptOpen` without the groups an explicit choice now covers (`keys`; null
 * for a choice made for every group at once). Returns `keptOpen` itself
 * when none of them was in it.
 */
export function forgetKeptOpenGroups(keptOpen: ReadonlySet<string>, keys: readonly string[] | null): ReadonlySet<string> {
  if (keptOpen.size === 0) return keptOpen;
  if (keys === null) return new Set();
  if (!keys.some((key) => keptOpen.has(key))) return keptOpen;
  const next = new Set(keptOpen);
  for (const key of keys) next.delete(key);
  return next;
}

export function familyStatus(family: SessionFamily, input: FamilyFlagsInput): SidebarFamilyStatus {
  return {
    running: anyMemberIn(family, input.runningIds),
    awaiting: input.awaitingIds ? anyMemberIn(family, input.awaitingIds) : false,
    unread: anyMemberIn(family, input.unreadIds),
    selected: isMember(family, input.selectedSessionId),
    transient: family.root.transient === true,
    ...(input.disconnectedIds && anyMemberIn(family, input.disconnectedIds) ? { disconnected: true } : {}),
  };
}

export function activityCounts(
  families: readonly SessionFamily[],
  input: Pick<SessionTreeInput, "runningIds" | "awaitingIds" | "unreadIds">,
): { running: number; awaiting: number; unread: number } {
  let running = 0;
  let awaiting = 0;
  let unread = 0;
  for (const family of families) {
    if (input.awaitingIds && anyMemberIn(family, input.awaitingIds)) awaiting++;
    else if (anyMemberIn(family, input.runningIds)) running++;
    if (anyMemberIn(family, input.unreadIds)) unread++;
  }
  return { running, awaiting, unread };
}

export function familyProjectKey(family: SessionFamily): string {
  return workspaceKeyOf(family.root);
}

function familyProjectRoot(family: SessionFamily): string {
  return family.root.projectRoot ?? family.root.cwd;
}

/**
 * SidebarProject for every key that is referenced. The root path comes from
 * the newest family of that key (families arrive newest first), then from the
 * current project, then from the pinned-project entry.
 */
export function createProjectResolver(
  uiState: SessionUiState,
  currentProject: { key: string; root: string } | null,
) {
  const roots = new Map<string, string>();
  const devices = new Map<string, SidebarDevice>();
  const projects = new Map<string, SidebarProject>();

  // A remote folder without a session here (pinned, current) takes its PC from the key, and its name from the PC's other folders.
  const deviceOf = (key: string): SidebarDevice | undefined => {
    const known = devices.get(key);
    if (known) return known;
    const deviceId = parseRemotePath(key)?.deviceId;
    if (!deviceId) return undefined;
    for (const device of devices.values()) if (device.id === deviceId) return device;
    return { id: deviceId, name: deviceId, online: false };
  };

  return {
    noteFamily(family: SessionFamily) {
      const key = familyProjectKey(family);
      if (!roots.has(key)) roots.set(key, familyProjectRoot(family));
      const remote = family.root.remote;
      if (remote && !devices.has(key)) devices.set(key, { id: remote.deviceId, name: remote.deviceName, online: remote.online });
    },
    get(key: string): SidebarProject {
      const cached = projects.get(key);
      if (cached) return cached;
      const pinnedEntry = Object.hasOwn(uiState.projects, key) ? uiState.projects[key] : undefined;
      const current = currentProject !== null && currentProject.key === key;
      const root = roots.get(key)
        ?? (current ? currentProject.root : undefined)
        ?? pinnedEntry?.root
        ?? key;
      const customName = storedProjectName(uiState, key) ?? null;
      const project: SidebarProject = {
        key,
        root,
        name: customName ?? projectNameOf(root),
        customName,
        pinned: pinnedEntry !== undefined,
        current,
        ...(deviceOf(key) ? { device: deviceOf(key) } : {}),
      };
      projects.set(key, project);
      return project;
    },
  };
}
