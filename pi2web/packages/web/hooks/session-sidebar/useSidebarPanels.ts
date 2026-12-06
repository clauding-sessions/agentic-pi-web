// The sidebar's two panels and how they show: the files below the sessions
// or Sessions | Files tabs, the files section's fold, the archive view over
// the tree, and the scroll positions a hidden panel would lose.
import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type UIEvent as ReactUIEvent } from "react";
import { useFilesPlacement } from "@/hooks/useFilesPlacement";
import { archiveViewState, filesFoldState, useSidebarMotion } from "@/hooks/useSidebarMotion";
import { saveFilesCollapsed, saveSidebarTab, type SidebarTab } from "@/lib/sidebar-prefs";
import type { SidebarPrefs } from "./useSidebarPrefs";

export function useSidebarPanels(isMobile: boolean, prefs: SidebarPrefs) {
  const { sidebarTab, setSidebarTab, filesCollapsed, setFilesCollapsed } = prefs;
  // The files below the sessions (desktop, by default: both in view, a
  // separator between them, the files section foldable to its header row),
  // or Sessions | Files tabs (the setting, and always on phones), each panel
  // shown alone. Both layouts render the same elements in the same order,
  // only attributes and a few rows of their own differ, so a switch (the
  // setting, the phone breakpoint) never remounts the explorer, the tree or
  // the picker. The tab, the folded section, the group choices and the
  // pinned section start as the server renders them and are restored from
  // browser storage after hydration; the layout's choice is read the same
  // way (useFilesPlacement's server snapshot).
  const filesPlacement = useFilesPlacement();
  const stacked = !isMobile && filesPlacement === "below";
  const sessionsTabRef = useRef<HTMLButtonElement>(null);
  const filesTabRef = useRef<HTMLButtonElement>(null);
  const sessionsPanelRef = useRef<HTMLDivElement>(null);
  const filesPanelRef = useRef<HTMLDivElement>(null);
  const panelScrollTopsRef = useRef(new WeakMap<Element, number>());
  const [archiveView, setArchiveViewState] = useState(false);
  // The fold and the archive view move (hooks/useSidebarMotion.ts): only
  // when the user folds or goes in or out, never on a restore, a drag, keys,
  // a resize or a layout switch, and not at all under reduced motion. The
  // current values tell a change from a repeat, which starts nothing.
  const { phase: filesFoldPhase, start: startFilesFold, end: endFilesFold } = useSidebarMotion();
  const { phase: archivePhase, start: startArchiveMotion, end: endArchiveMotion } = useSidebarMotion();
  const filesCollapsedRef = useRef(filesCollapsed);
  filesCollapsedRef.current = filesCollapsed;
  const archiveViewRef = useRef(archiveView);
  archiveViewRef.current = archiveView;
  const setArchiveView = useCallback((open: boolean) => {
    if (open !== archiveViewRef.current) startArchiveMotion(open ? "in" : "out");
    setArchiveViewState(open);
  }, [startArchiveMotion]);
  const filesFold = filesFoldState(filesCollapsed, filesFoldPhase);
  const archiveMotion = archiveViewState(archiveView, archivePhase);

  // With the files below the sessions there are no tabs: whatever would pick
  // one (the archive view, the search's fallback) leaves the saved tab as it
  // is, for the tabs layout and phones.
  const switchTab = useCallback((tab: SidebarTab) => {
    if (stacked) return;
    setSidebarTab(tab);
    saveSidebarTab(tab);
  }, [setSidebarTab, stacked]);

  // Every fold and unfold goes through here (the toggle, revealFiles, the
  // file search, changes and upload keys, a file manager error), and moves;
  // the restore after hydration sets the state directly and does not.
  const setFilesSectionCollapsed = useCallback((collapsed: boolean) => {
    if (collapsed !== filesCollapsedRef.current) startFilesFold(collapsed ? "out" : "in");
    setFilesCollapsed(collapsed);
    saveFilesCollapsed(collapsed);
  }, [setFilesCollapsed, startFilesFold]);

  // A hidden panel is display: none, and browsers do not reliably keep the
  // scroll position of what it holds. Positions are noted as the user
  // scrolls and put back when the panel (the tree under the archive view,
  // the folded files section) shows again, in either layout; SessionTree then
  // re-reads its window from them. A hidden one is skipped: it has no box.
  const rememberScroll = useCallback((event: ReactUIEvent<HTMLDivElement>) => {
    const target = event.target;
    if (target instanceof Element) panelScrollTopsRef.current.set(target, target.scrollTop);
  }, []);
  useLayoutEffect(() => {
    for (const panel of [sessionsPanelRef.current, filesPanelRef.current]) {
      if (!panel || panel.hidden) continue;
      for (const element of panel.querySelectorAll<HTMLElement>(".session-tree-scroll, .sidebar-files-scroll")) {
        const saved = panelScrollTopsRef.current.get(element);
        if (saved !== undefined && element.scrollTop !== saved) element.scrollTop = saved;
      }
    }
  }, [sidebarTab, archiveView, stacked, filesCollapsed]);

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next: SidebarTab = event.key === "Home" ? "sessions"
      : event.key === "End" ? "files"
      : sidebarTab === "sessions" ? "files" : "sessions";
    switchTab(next);
    (next === "sessions" ? sessionsTabRef : filesTabRef).current?.focus();
  };

  return {
    stacked,
    sidebarTab,
    switchTab,
    handleTabKeyDown,
    filesCollapsed,
    setFilesSectionCollapsed,
    filesFold,
    endFilesFold,
    archiveView,
    setArchiveView,
    archiveMotion,
    endArchiveMotion,
    sessionsTabRef,
    filesTabRef,
    sessionsPanelRef,
    filesPanelRef,
    panelScrollTopsRef,
    rememberScroll,
  };
}

export type SidebarPanels = ReturnType<typeof useSidebarPanels>;
