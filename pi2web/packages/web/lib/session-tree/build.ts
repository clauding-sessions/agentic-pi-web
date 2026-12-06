// The sidebar's rows: buildSessionTree() for the project groups, pushRecentRows() for the recent list.

import { listSessionFamilies, type SessionFamily } from "../sessions/session-family";
import {
  GROUP_VISIBLE_LIMIT,
  isWorkflowFamily,
  PINNED_MORE_KEY,
  PINNED_VISIBLE_LIMIT,
  RECENT_SECTIONS,
  type RecentListInput,
  type RecentSection,
  type SessionRowContext,
  type SessionTreeInput,
  type SessionTreeModel,
  type SidebarProject,
  type SidebarRow,
  WORKFLOW_RUNS_VISIBLE_LIMIT,
} from "./types";
import {
  activityCounts,
  anyMemberIn,
  compareDesc,
  createProjectResolver,
  familyEntry,
  type FamilyFlagsInput,
  familyIds,
  familyProjectKey,
  familyStatus,
  finiteNumber,
  isFamilyArchived,
  isFamilyPinned,
  isGroupExpanded,
  timeOf,
} from "./families";
import { deviceSegments, isDeviceExpanded } from "./devices";
import { shownMoreFor, visibleFamilies } from "./show-more";

export function sessionRow(
  family: SessionFamily,
  context: SessionRowContext,
  project: SidebarProject,
  input: FamilyFlagsInput,
): SidebarRow {
  return {
    kind: "session",
    key: `session:${context}:${family.root.id}`,
    family,
    context,
    project,
    status: familyStatus(family, input),
  };
}

/** Local midnight of the day `time` falls on, in the viewer's time zone. */
export function startOfLocalDay(time: number): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Local midnight `days` calendar days before `dayStart` (a DST day is not 24 hours). */
function localDaysBefore(dayStart: number, days: number): number {
  const date = new Date(dayStart);
  date.setDate(date.getDate() - days);
  return date.getTime();
}

/**
 * A family's date section in the recent list: a running family is today's,
 * it is active now; an idle one goes by its activity (`latestModified`, the
 * time its row shows) against the viewer's local days: today, yesterday, the
 * 7 days before today (yesterday apart), or earlier. An unparsable time is
 * earlier.
 */
export function recentSectionOf(family: SessionFamily, runningIds: ReadonlySet<string>, today: number): RecentSection {
  if (anyMemberIn(family, runningIds)) return "today";
  const time = timeOf(family.latestModified);
  if (time >= today) return "today";
  if (time >= localDaysBefore(today, 1)) return "yesterday";
  if (time >= localDaysBefore(today, 7)) return "week";
  return "earlier";
}

/**
 * The "show more" row: how many families are still hidden, and whether
 * "show less" would fold anything back (only rows "show more" revealed; the
 * running, unread or selected ones stay). Null when neither applies.
 */
function moreRowState(total: number, visible: number, revealed: number): { hidden: number; canShowLess: boolean } | null {
  const hidden = total - visible;
  const canShowLess = revealed > 0;
  return hidden > 0 || canShowLess ? { hidden, canShowLess } : null;
}

export function buildSessionTree(input: SessionTreeInput): SessionTreeModel {
  const { uiState, runningIds, currentProject } = input;
  const families = listSessionFamilies(input.sessions);
  const resolver = createProjectResolver(uiState, currentProject);

  let archivedCount = 0;
  const pinnedFamilies: SessionFamily[] = [];
  // Live families outside the pinned section, newest first: the recent list's.
  const otherFamilies: SessionFamily[] = [];
  // Insertion order follows family activity (newest first).
  const projectFamilies = new Map<string, SessionFamily[]>();
  const projectActivity = new Map<string, number>();
  // Projects with a live family that has a file (pinned families included).
  const savedKeys = new Set<string>();

  for (const family of families) {
    if (isFamilyArchived(family, uiState, runningIds)) {
      archivedCount++;
      continue;
    }
    resolver.noteFamily(family);
    const key = familyProjectKey(family);
    const activity = timeOf(family.latestModified);
    projectActivity.set(key, Math.max(projectActivity.get(key) ?? -Infinity, activity));
    if (!family.root.transient) savedKeys.add(key);
    if (isFamilyPinned(family, uiState, runningIds)) {
      pinnedFamilies.push(family);
      continue;
    }
    otherFamilies.push(family);
    const list = projectFamilies.get(key);
    if (list) list.push(family);
    else projectFamilies.set(key, [family]);
  }

  // A spacer keeps the first section's header off the toolbar's line (#1338).
  const rows: SidebarRow[] = [{ kind: "spacer", key: "top-spacer" }];

  // Pinned section: newest pin first; ties keep family activity order.
  if (pinnedFamilies.length > 0) {
    const pinnedAt = (family: SessionFamily) => finiteNumber(familyEntry(uiState, family.root.id)?.pinnedAt) ?? 0;
    const sorted = pinnedFamilies
      .map((family, index) => ({ family, index }))
      .sort((a, b) => compareDesc(pinnedAt(a.family), pinnedAt(b.family)) || a.index - b.index)
      .map(({ family }) => family);
    const { running, awaiting, unread } = activityCounts(sorted, input);
    rows.push({ kind: "pinned-header", key: "pinned-header", count: sorted.length, collapsed: input.pinnedCollapsed, running, awaiting, unread });
    if (!input.pinnedCollapsed) {
      const { visible, revealed, nextShown } = visibleFamilies(sorted, PINNED_VISIBLE_LIMIT, shownMoreFor(input.moreShown, PINNED_MORE_KEY), input);
      for (const family of visible) {
        rows.push(sessionRow(family, "pinned", resolver.get(familyProjectKey(family)), input));
      }
      const more = moreRowState(sorted.length, visible.length, revealed);
      if (more) rows.push({ kind: "pinned-more", key: "pinned-more", ...more, nextShown });
    }
    rows.push({ kind: "spacer", key: "pinned-spacer" });
  }

  // Projects: live non-pinned families, the current project, pinned projects.
  const projectKeys: string[] = [...projectFamilies.keys()];
  const seen = new Set(projectKeys);
  const addKey = (key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    projectKeys.push(key);
  };
  if (currentProject) addKey(currentProject.key);
  for (const key of Object.keys(uiState.projects)) addKey(key);

  const projects = projectKeys.map((key) => resolver.get(key));
  // A Map: a stored key such as "constructor" must not find a prototype member.
  const rank = new Map<string, number>();
  (uiState.projectOrder ?? []).forEach((key, index) => {
    if (!rank.has(key)) rank.set(key, index);
  });
  const recordable = (project: SidebarProject) => project.pinned || savedKeys.has(project.key);
  // Projects without a place come first, in the fallback order, the ones that
  // are not saved on their own (transient only, the empty current project)
  // before the others: saving those then changes nothing on screen.
  type Indexed = { project: SidebarProject; index: number };
  const orderBand = (band: Indexed[], fallback: (a: Indexed, b: Indexed) => number): SidebarProject[] => [
    ...band
      .filter(({ project }) => !rank.has(project.key))
      .sort((a, b) => Number(recordable(a.project)) - Number(recordable(b.project)) || fallback(a, b)),
    ...band
      .filter(({ project }) => rank.has(project.key))
      .sort((a, b) => (rank.get(a.project.key) ?? 0) - (rank.get(b.project.key) ?? 0)),
  ].map(({ project }) => project);
  const activityOf = (project: SidebarProject) => projectActivity.get(project.key)
    ?? (project.current ? Infinity : -Infinity);
  const projectPinnedAt = (project: SidebarProject) => finiteNumber(uiState.projects[project.key]?.pinnedAt) ?? 0;
  const indexed = projects.map((project, index) => ({ project, index }));
  const pinnedProjects = orderBand(
    indexed.filter(({ project }) => project.pinned),
    (a, b) => compareDesc(projectPinnedAt(b.project), projectPinnedAt(a.project)) || a.index - b.index,
  );
  const otherProjects = orderBand(
    indexed.filter(({ project }) => !project.pinned),
    (a, b) => compareDesc(activityOf(a.project), activityOf(b.project)) || a.index - b.index,
  );
  const orderedProjects = [...pinnedProjects, ...otherProjects];
  const unorderedKeys = (band: SidebarProject[]) => band.filter((project) => !rank.has(project.key)).map((project) => project.key);
  const unorderedKeysByBand = { pinned: unorderedKeys(pinnedProjects), other: unorderedKeys(otherProjects) };
  const projectKeysToRecord = orderedProjects
    .filter((project) => !rank.has(project.key) && recordable(project))
    .map((project) => project.key);

  if (input.listMode === "recent" && input.recent) {
    const shown = pushRecentRows(rows, otherFamilies, input, input.recent, (family) => resolver.get(familyProjectKey(family)));
    if (shown) rows.push({ kind: "spacer", key: "footer-spacer" });
    rows.push({ kind: "footer-open", key: "footer-open" });
    if (archivedCount > 0) rows.push({ kind: "footer-archived", key: "footer-archived", count: archivedCount });
    return { rows, projects: orderedProjects, archivedCount, unorderedKeysByBand, projectKeysToRecord };
  }

  // A remote PC's folders follow its header row (T12.4/2); a folded PC hides them.
  for (const [index, segment] of deviceSegments(orderedProjects).entries()) {
    // A gap between two groups, open or folded (#1338): headers right on the
    // rows above them read as one list.
    if ("project" in segment) {
      if (index > 0) rows.push({ kind: "spacer", key: `group-spacer:${segment.project.key}` });
      pushGroupRows(rows, segment.project, projectFamilies.get(segment.project.key) ?? [], input);
      continue;
    }
    const { device, projects: folders } = segment;
    if (index > 0) rows.push({ kind: "spacer", key: `group-spacer:device:${device.id}` });
    const expanded = isDeviceExpanded(device, input.devicesCollapsed);
    const counts = activityCounts(folders.flatMap((project) => projectFamilies.get(project.key) ?? []), input);
    rows.push({ kind: "device", key: `device:${device.id}`, device, count: folders.length, expanded, ...counts });
    if (!expanded) continue;
    for (const [folderIndex, project] of folders.entries()) {
      if (folderIndex > 0) rows.push({ kind: "spacer", key: `group-spacer:${project.key}` });
      pushGroupRows(rows, project, projectFamilies.get(project.key) ?? [], input);
    }
  }

  // One spacer parts the groups from the footer, as one parts the pinned
  // section from them.
  if (orderedProjects.length > 0) rows.push({ kind: "spacer", key: "footer-spacer" });
  rows.push({ kind: "footer-open", key: "footer-open" });
  if (archivedCount > 0) rows.push({ kind: "footer-archived", key: "footer-archived", count: archivedCount });

  return { rows, projects: orderedProjects, archivedCount, unorderedKeysByBand, projectKeysToRecord };
}

/** One project's group: its header, and while open its sessions (workflow sessions folded under their own header). */
function pushGroupRows(rows: SidebarRow[], project: SidebarProject, allGroupFamilies: readonly SessionFamily[], input: SessionTreeInput): void {
  // [agentic-fork] Workflow sessions fold into one header below the project's own sessions.
  const groupFamilies = allGroupFamilies.filter((family) => !isWorkflowFamily(family));
  const workflowFamilies = allGroupFamilies.filter(isWorkflowFamily);
  const expanded = isGroupExpanded(project, input.groupExpansion);
  const { running, awaiting, unread } = activityCounts(allGroupFamilies, input);
  rows.push({ kind: "group", key: `group:${project.key}`, project, expanded, running, awaiting, unread });

  if (expanded && workflowFamilies.length > 0) {
    if (groupFamilies.length > 0) {
      const { visible, revealed, nextShown } = visibleFamilies(groupFamilies, GROUP_VISIBLE_LIMIT, shownMoreFor(input.moreShown, project.key), input);
      for (const family of visible) rows.push(sessionRow(family, "group", project, input));
      const more = moreRowState(groupFamilies.length, visible.length, revealed);
      if (more) rows.push({ kind: "group-more", key: `more:${project.key}`, projectKey: project.key, ...more, nextShown });
    }
    // The open session's row shows: its header opens with it.
    const selected = input.selectedSessionId;
    const open = (input.workflowRunsExpanded?.has(project.key) ?? false)
      || (selected !== null && workflowFamilies.some((family) => familyIds(family).includes(selected)));
    rows.push({ kind: "workflow-runs", key: `workflow-runs:${project.key}`, projectKey: project.key, count: workflowFamilies.length, expanded: open, ...activityCounts(workflowFamilies, input) });
    if (open) for (const family of workflowFamilies.slice(0, WORKFLOW_RUNS_VISIBLE_LIMIT)) rows.push(sessionRow(family, "group", project, input));
    if (open && workflowFamilies.length > WORKFLOW_RUNS_VISIBLE_LIMIT) {
      rows.push({ kind: "workflow-runs-all", key: `workflow-runs-all:${project.key}`, projectKey: project.key, hidden: workflowFamilies.length - WORKFLOW_RUNS_VISIBLE_LIMIT });
    }
  } else if (expanded) {
    if (groupFamilies.length === 0) {
      rows.push({ kind: "group-empty", key: `empty:${project.key}`, project });
    } else {
      const { visible, revealed, nextShown } = visibleFamilies(groupFamilies, GROUP_VISIBLE_LIMIT, shownMoreFor(input.moreShown, project.key), input);
      for (const family of visible) rows.push(sessionRow(family, "group", project, input));
      const more = moreRowState(groupFamilies.length, visible.length, revealed);
      if (more) rows.push({ kind: "group-more", key: `more:${project.key}`, projectKey: project.key, ...more, nextShown });
    }
  }
}

/**
 * The recent list's rows: `families` (live, not pinned, newest first), the
 * running ones on top, under one header per date section that has any (all
 * of them Today's, recentSectionOf()), a spacer
 * between two sections. A folded section keeps its header, with the counts
 * its dots show. Every family shows: the rows are virtualized, and a date
 * section has no "show more". Returns whether any section was added.
 *
 * Running families go by creation time (newest first), never by activity:
 * their new messages never move them, and two runs never trade places under
 * the pointer. The others go by activity, then creation time. A family moves
 * to the top once when its run starts, and once when it ends, to the top of
 * the idle ones: its last message is then the newest. That needs the list
 * that has that message with the running set that has the run's end, which
 * the sidebar applies in one render (its running poll).
 */
function pushRecentRows(
  rows: SidebarRow[],
  families: readonly SessionFamily[],
  input: SessionTreeInput,
  recent: RecentListInput,
  projectOf: (family: SessionFamily) => SidebarProject,
): boolean {
  const sorted = families
    .map((family, index) => ({
      family,
      index,
      running: anyMemberIn(family, input.runningIds),
      activity: timeOf(family.latestModified),
      created: timeOf(family.root.created),
    }))
    .sort((a, b) => Number(b.running) - Number(a.running)
      || (a.running ? 0 : compareDesc(a.activity, b.activity))
      || compareDesc(a.created, b.created)
      || a.index - b.index);
  const bySection = new Map<RecentSection, SessionFamily[]>();
  for (const { family } of sorted) {
    const section = recentSectionOf(family, input.runningIds, recent.today);
    const list = bySection.get(section);
    if (list) list.push(family);
    else bySection.set(section, [family]);
  }
  let shown = false;
  for (const section of RECENT_SECTIONS) {
    const sectionFamilies = bySection.get(section);
    if (!sectionFamilies) continue;
    if (shown) rows.push({ kind: "spacer", key: `recent-spacer:${section}` });
    shown = true;
    const collapsed = recent.collapsed.has(section);
    rows.push({ kind: "recent-header", key: `recent:${section}`, section, count: sectionFamilies.length, collapsed, ...activityCounts(sectionFamilies, input) });
    if (collapsed) continue;
    for (const family of sectionFamilies) rows.push(sessionRow(family, "recent", projectOf(family), input));
  }
  return shown;
}

/**
 * The next `projectKeysToRecord` the sidebar saves on its own, at most `limit`,
 * taken from the bottom up. Saved keys go in front of the list and render right
 * below the unsaved ones, so each batch lands where it already shows and the
 * unsaved keys above it stay above it. A key sent before but still unsaved
 * (refused, or no room left) ends the batch: a key saved above it would drop
 * below it.
 */
export function nextProjectKeysToRecord(toRecord: readonly string[], sent: ReadonlySet<string>, limit: number): string[] {
  let first = toRecord.length;
  while (first > 0 && toRecord.length - first < limit && !sent.has(toRecord[first - 1])) first--;
  return toRecord.slice(first);
}
