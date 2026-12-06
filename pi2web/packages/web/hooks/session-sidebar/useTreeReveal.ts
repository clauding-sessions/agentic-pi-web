// The rows the trees are asked to bring into view (SessionTreeReveal): the
// open session's, a moved group's, and in the archive view a project's header.
import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionUiState } from "@pi2web/shared/ui-state";
import { locateSessionRow } from "@/lib/session-tree/layout";
import type { SessionTreeReveal } from "@/lib/session-tree/types";
import { savePinnedCollapsed, saveRecentCollapsed, withNewestGroupChoices, type SidebarTab } from "@/lib/sidebar-prefs";
import type { SessionList } from "./useSessionList";
import type { SidebarPrefs } from "./useSidebarPrefs";
import type { SidebarTree } from "./useSidebarTree";

interface Options {
  selectedSessionId: string | null;
  list: SessionList;
  uiState: SessionUiState;
  uiStateLoaded: boolean;
  prefs: SidebarPrefs;
  tree: SidebarTree;
  stacked: boolean;
  sidebarTab: SidebarTab;
  archiveView: boolean;
  sessionSearchOpen: boolean;
  sessionSearchQuery: string;
}

export function useTreeReveal({ selectedSessionId, list, uiState, uiStateLoaded, prefs, tree, stacked, sidebarTab, archiveView, sessionSearchOpen, sessionSearchQuery }: Options) {
  const { allSessions, runningSessionIds, loading } = list;
  const { groupExpansion, pinnedCollapsed, setPinnedCollapsed, listMode, recentCollapsed, setRecentCollapsed, sidebarPrefsRestored } = prefs;
  const { shownGroupExpansion, recentList, saveGroupChoices } = tree;
  // A row the main tree should scroll to (a fork's new row); see
  // SessionTreeReveal. Held until the tree says it is done with it.
  const [treeReveal, setTreeReveal] = useState<SessionTreeReveal | null>(null);
  const treeRevealIdRef = useRef(0);
  const handleRevealHandled = useCallback((id: number) => {
    setTreeReveal((current) => (current?.id === id ? null : current));
  }, []);
  // The archive view's own: a project's "View archived" puts its header on top.
  const [archiveReveal, setArchiveReveal] = useState<SessionTreeReveal | null>(null);
  const handleArchiveRevealHandled = useCallback((id: number) => {
    setArchiveReveal((current) => (current?.id === id ? null : current));
  }, []);

  // The session open in the chat has its row in view, however it was opened
  // (#1595): a row click, a search pick, a fork, a reload or a link
  // (`?session=`), a notification, the agent switcher. One effect, keyed on
  // the selected id, so a new way to open a session needs nothing here. A new
  // selection waits for the list, the ui state and the browser's folds (React
  // may apply the mount effect's restore after the list has rendered: read
  // before it, a folded group looks open and its fold comes back over the
  // revealed row), and for the main tree to be on the page (not the files
  // tab, the archive view or search results over it). Then, once, it opens
  // the fold over the row as the user's own choice would (the pinned
  // section, or a group folded on purpose) and asks the tree for the row
  // (locateSessionRow()); the tree's reveal waits for the row and lets go of
  // it if it does not turn up. The tree scrolls only when the row is not
  // wholly in view ("nearest": a row cut by an edge moves just far enough).
  // Focus stays put, except where a fork says it may move. Nothing else
  // scrolls the tree: a run, the running poll, a list reload or another
  // tab's change reach the effect only while a selection still waits.
  const mainTreeShown = (stacked || sidebarTab === "sessions")
    && !archiveView
    && !(sessionSearchOpen && sessionSearchQuery.trim() !== "");
  // The selection still to reveal, and the last one seen.
  const openRevealRef = useRef<string | null>(null);
  const openRevealSessionIdRef = useRef<string | null>(null);
  // A fork's focus rule for its copy's row (openForked), used by the reveal of that session only.
  const openRevealFocusRef = useRef<{ sessionId: string; takeFocusFrom: (active: Element) => boolean } | null>(null);
  useEffect(() => {
    if (selectedSessionId !== openRevealSessionIdRef.current) {
      openRevealSessionIdRef.current = selectedSessionId;
      openRevealRef.current = selectedSessionId;
    }
    const sessionId = openRevealRef.current;
    // What the tree waits for before it shows rows (treeLoading below), the folds, the tree on the page.
    if (!sessionId || loading || !uiStateLoaded || !sidebarPrefsRestored || !mainTreeShown) return;
    openRevealRef.current = null;
    const focus = openRevealFocusRef.current;
    openRevealFocusRef.current = null;
    const location = locateSessionRow({
      sessions: allSessions,
      uiState,
      runningIds: runningSessionIds,
      groupExpansion: shownGroupExpansion,
      pinnedCollapsed,
      listMode,
      recent: recentList,
    }, sessionId);
    if (!location) return;
    if (location.unfoldPinned) {
      setPinnedCollapsed(false);
      savePinnedCollapsed(false);
    }
    const unfoldRecent = location.unfoldRecent;
    if (unfoldRecent) {
      const next = recentCollapsed.filter((section) => section !== unfoldRecent);
      setRecentCollapsed(next);
      saveRecentCollapsed(next);
    }
    if (location.unfoldGroup) {
      saveGroupChoices(withNewestGroupChoices(groupExpansion, { [location.projectKey]: true }), [location.projectKey]);
    }
    treeRevealIdRef.current += 1;
    setTreeReveal({
      id: treeRevealIdRef.current,
      at: Date.now(),
      rowKey: location.rowKey,
      block: "nearest",
      ...(focus?.sessionId === sessionId ? { takeFocusFrom: focus.takeFocusFrom } : {}),
    });
  }, [selectedSessionId, allSessions, uiState, runningSessionIds, shownGroupExpansion, groupExpansion, pinnedCollapsed, setPinnedCollapsed, listMode, recentList, recentCollapsed, setRecentCollapsed, loading, uiStateLoaded, sidebarPrefsRestored, mainTreeShown, saveGroupChoices]);

  // The open session's row once more, in the list just switched to (Sort by date).
  const revealSelectedAgain = useCallback(() => {
    openRevealRef.current = selectedSessionId;
  }, [selectedSessionId]);

  // A moved group (a drop, Move up/down) is scrolled into view; kept mounted
  // until then, it is still there for the menu to give focus back to.
  const revealGroup = useCallback((projectKey: string) => {
    treeRevealIdRef.current += 1;
    setTreeReveal({ id: treeRevealIdRef.current, at: Date.now(), rowKey: `group:${projectKey}` });
  }, []);

  // A project's archive header, on top of the archive view.
  const revealArchiveProject = useCallback((projectKey: string) => {
    treeRevealIdRef.current += 1;
    setArchiveReveal({ id: treeRevealIdRef.current, at: Date.now(), rowKey: `archive:${projectKey}`, block: "start" });
  }, []);

  return {
    treeReveal,
    handleRevealHandled,
    archiveReveal,
    handleArchiveRevealHandled,
    openRevealFocusRef,
    revealSelectedAgain,
    revealGroup,
    revealArchiveProject,
  };
}

export type TreeReveal = ReturnType<typeof useTreeReveal>;
