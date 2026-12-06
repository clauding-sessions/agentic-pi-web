// What the session list shows (lib/session-tree/): every project's group
// or the recent list, the archive view, the families and projects the menus
// count, and the project order saved as projects turn up.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MAX_PROJECT_ORDER_KEYS, MAX_SESSION_UI_IDS_PER_REQUEST, type SessionUiState, type SessionUiStateRequest } from "@pi2web/shared/ui-state";
import { mergeProjectChoices } from "@/lib/sessions/new-session-context";
import { getProjectActivity, getRecentProjects } from "@/lib/sessions/project-groups";
import { listSessionFamilies } from "@/lib/sessions/session-family";
import { buildArchiveRows } from "@/lib/session-tree/archive";
import { buildSessionTree, nextProjectKeysToRecord } from "@/lib/session-tree/build";
import { effectiveGroupExpansion, familyIds, forgetKeptOpenGroups, isFamilyArchived, keepOutgoingGroupOpen } from "@/lib/session-tree/families";
import { forgetShownMoreOfFolded } from "@/lib/session-tree/show-more";
import type { RecentListInput } from "@/lib/session-tree/types";
import { saveGroupExpansion } from "@/lib/session-sidebar/sidebar-prefs";
import { workspaceKeyOf } from "@/lib/navigation/workspace-memory";
import { useLocalDayStart } from "./useLocalDayStart";
import type { SessionList } from "./useSessionList";
import type { SidebarPrefs } from "./useSidebarPrefs";

interface Options {
  list: SessionList;
  uiState: SessionUiState;
  uiStateSynced: boolean;
  applyUiStateRequest: (request: SessionUiStateRequest) => Promise<boolean>;
  unreadSessionIds: Set<string>;
  selectedSessionId: string | null;
  selectedProject: { root: string; key: string } | null;
  prefs: SidebarPrefs;
  /** The archive view is rendered (its way out included): its rows are built. */
  archiveMounted: boolean;
}

export function useSidebarTree({ list, uiState, uiStateSynced, applyUiStateRequest, unreadSessionIds, selectedSessionId, selectedProject, prefs, archiveMounted }: Options) {
  const { allSessions, runningSessionIds, awaitingInputSessionIds, remoteDisconnectedSessionIds, loading, sessionDetailsLoaded } = list;
  const { groupExpansion, setGroupExpansion, pinnedCollapsed, listMode, recentCollapsed, archiveCollapsed, workflowRunsExpanded, devicesCollapsed } = prefs;
  // Project groups: the groups kept open for the page after they stopped
  // being current (keepOutgoingGroupOpen; never saved) and how many families
  // "show more" has revealed per group (SHOW_MORE_STEP a click), beside the
  // saved choices (useSidebarPrefs).
  const [keptOpenGroups, setKeptOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [moreShown, setMoreShown] = useState<Readonly<Record<string, number>>>({});

  const recentProjects = useMemo(() => getRecentProjects(allSessions), [allSessions]);

  const sessionFamilies = useMemo(() => listSessionFamilies(allSessions), [allSessions]);
  const familyByRootId = useMemo(
    () => new Map(sessionFamilies.map((family) => [family.root.id, family])),
    [sessionFamilies],
  );

  // Every session id of an archived family (search tags them), and how many
  // families each project has in the archive.
  const archiveIndex = useMemo(() => {
    const ids = new Set<string>();
    const countByProject = new Map<string, number>();
    for (const family of sessionFamilies) {
      if (!isFamilyArchived(family, uiState, runningSessionIds)) continue;
      for (const id of familyIds(family)) ids.add(id);
      const key = workspaceKeyOf(family.root);
      countByProject.set(key, (countByProject.get(key) ?? 0) + 1);
    }
    return { ids, countByProject };
  }, [sessionFamilies, uiState, runningSessionIds]);

  // Per-project activity counts (running / unread) for the files tab's project menu.
  // Uses the same stable server key as the project list and filtering. An
  // archived family is out of sight, so it does not count as activity.
  const projectActivity = useMemo(
    () => getProjectActivity(
      archiveIndex.ids.size === 0 ? allSessions : allSessions.filter((session) => !archiveIndex.ids.has(session.id)),
      runningSessionIds,
      unreadSessionIds,
    ),
    [allSessions, archiveIndex, runningSessionIds, unreadSessionIds],
  );

  // The tree of every project. Its group for the current project exists even
  // without sessions (a fresh custom path, a new worktree).
  const currentProjectKey = selectedProject?.key ?? null;
  const currentProjectRoot = selectedProject?.root ?? null;
  const currentProject = useMemo(
    () => (currentProjectKey && currentProjectRoot ? { key: currentProjectKey, root: currentProjectRoot } : null),
    [currentProjectKey, currentProjectRoot],
  );
  // What the tree shows and every toggle reads: the saved choices over the
  // groups kept open for the page. Writes go to the saved choices alone
  // (saveGroupChoices).
  const shownGroupExpansion = useMemo(
    () => effectiveGroupExpansion(groupExpansion, keptOpenGroups),
    [groupExpansion, keptOpenGroups],
  );
  // The recent list: the viewer's day and the folded date sections.
  const today = useLocalDayStart();
  const recentList = useMemo<RecentListInput>(
    () => ({ today, collapsed: new Set(recentCollapsed) }),
    [today, recentCollapsed],
  );
  const model = useMemo(() => buildSessionTree({
    sessions: allSessions,
    uiState,
    runningIds: runningSessionIds,
    awaitingIds: awaitingInputSessionIds,
    disconnectedIds: remoteDisconnectedSessionIds,
    unreadIds: unreadSessionIds,
    selectedSessionId,
    currentProject,
    groupExpansion: shownGroupExpansion,
    moreShown,
    pinnedCollapsed,
    listMode,
    recent: recentList,
    workflowRunsExpanded, // [agentic-fork]
    devicesCollapsed,
  }), [allSessions, uiState, runningSessionIds, awaitingInputSessionIds, remoteDisconnectedSessionIds, unreadSessionIds, selectedSessionId, currentProject, shownGroupExpansion, moreShown, pinnedCollapsed, listMode, recentList, workflowRunsExpanded, devicesCollapsed]);
  // Built while the archive view is rendered, its way out included: it
  // leaves as it was, not empty.
  const archiveCollapsedSet = useMemo(() => new Set(archiveCollapsed), [archiveCollapsed]);
  const archiveRows = useMemo(() => (archiveMounted ? buildArchiveRows({
    sessions: allSessions,
    uiState,
    runningIds: runningSessionIds,
    awaitingIds: awaitingInputSessionIds,
    disconnectedIds: remoteDisconnectedSessionIds,
    unreadIds: unreadSessionIds,
    selectedSessionId,
    currentProject,
    collapsed: archiveCollapsedSet,
  }) : []), [archiveMounted, allSessions, uiState, runningSessionIds, awaitingInputSessionIds, remoteDisconnectedSessionIds, unreadSessionIds, selectedSessionId, currentProject, archiveCollapsedSet]);
  // The archive's projects, top to bottom, folded or not.
  const archiveGroups = useMemo(
    () => archiveRows.flatMap((row) => (row.kind === "archive-group" ? [row] : [])),
    [archiveRows],
  );
  const projectByKey = useMemo(
    () => new Map(model.projects.map((project) => [project.key, project])),
    [model.projects],
  );

  // The project order is saved as projects turn up: a project without a place
  // renders at the top of its band, and saving it puts it at the top of the
  // list, so nothing moves on screen; from then on only a drag or Move up/down
  // moves it. The first save (an empty order) records the activity order the
  // user sees. It waits for real server state (a failed GET leaves the local
  // state empty: archived projects would count as live) and for the session
  // details (the summary rows' times are file mtimes). When more keys wait
  // than one request holds, the bottom ones go first
  // (nextProjectKeysToRecord): a batch never lands below keys still unsaved.
  // Each key is sent once per page: a refused save is not retried in a loop,
  // and keys that do not fit a full list are not sent again and again. A
  // background save fails quietly (the raw apply, no toast).
  const recordedOrderKeysRef = useRef(new Set<string>());
  const projectKeysToRecord = model.projectKeysToRecord;
  const storedOrderLength = uiState.projectOrder?.length ?? 0;
  useEffect(() => {
    if (loading || !uiStateSynced || !sessionDetailsLoaded) return;
    if (storedOrderLength >= MAX_PROJECT_ORDER_KEYS) return;
    const recorded = recordedOrderKeysRef.current;
    const keys = nextProjectKeysToRecord(projectKeysToRecord, recorded, MAX_SESSION_UI_IDS_PER_REQUEST);
    if (keys.length === 0) return;
    for (const key of keys) recorded.add(key);
    void applyUiStateRequest({ action: "add-projects", keys });
  }, [applyUiStateRequest, loading, projectKeysToRecord, sessionDetailsLoaded, storedOrderLength, uiStateSynced]);

  // Every project in the groups' order, then those with sessions but no
  // group (all of them archived, or pinned while the project is not): the
  // project menus of the files tab and of the bar above a fresh composer,
  // with the names the user gave them.
  const projectNames = uiState.projectNames;
  const projectChoiceList = useMemo(
    () => mergeProjectChoices(model.projects, recentProjects, projectNames),
    [model.projects, recentProjects, projectNames],
  );

  // Picking a session in another group makes its project current. The group
  // that was current keeps its look instead of folding up under the pointer
  // (keepOutgoingGroupOpen), before the browser paints the change. For the
  // page only: saved, every project visited would come back open after a reload.
  const previousCurrentProjectKeyRef = useRef(currentProjectKey);
  useLayoutEffect(() => {
    const previous = previousCurrentProjectKeyRef.current;
    previousCurrentProjectKeyRef.current = currentProjectKey;
    if (previous === null || previous === currentProjectKey) return;
    const outgoing = projectByKey.get(previous);
    setKeptOpenGroups((kept) => keepOutgoingGroupOpen(kept, groupExpansion, outgoing));
  }, [currentProjectKey, groupExpansion, projectByKey]);

  // An explicit choice for the groups `keys` (null: every group): saved, and
  // it replaces what the page kept open for them.
  // A group it folds also drops its "show more" window: opened again, it
  // shows its first rows only.
  const saveGroupChoices = useCallback((next: Readonly<Record<string, boolean>>, keys: readonly string[] | null) => {
    setGroupExpansion(next);
    saveGroupExpansion(next);
    setKeptOpenGroups((kept) => forgetKeptOpenGroups(kept, keys));
    setMoreShown((shown) => forgetShownMoreOfFolded(shown, next, keys));
  }, [setGroupExpansion]);

  const treeSelectionInput = useMemo(() => ({
    sessions: allSessions,
    uiState,
    runningIds: runningSessionIds,
    awaitingIds: awaitingInputSessionIds,
    disconnectedIds: remoteDisconnectedSessionIds,
    unreadIds: unreadSessionIds,
    selectedSessionId,
  }), [allSessions, uiState, runningSessionIds, awaitingInputSessionIds, remoteDisconnectedSessionIds, unreadSessionIds, selectedSessionId]);

  return {
    model,
    projectByKey,
    familyByRootId,
    archiveIndex,
    archiveRows,
    archiveGroups,
    projectActivity,
    projectNames,
    projectChoiceList,
    shownGroupExpansion,
    recentList,
    setMoreShown,
    saveGroupChoices,
    treeSelectionInput,
  };
}

export type SidebarTree = ReturnType<typeof useSidebarTree>;
