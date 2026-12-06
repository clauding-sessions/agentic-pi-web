// Where focus goes in the sidebar when the control that had it goes away:
// a row or header found where the tree shows it now, the archive's Back,
// the selected tab; and the files' controls once a request brings them up.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import type { ProjectWorktreePickerHandle } from "@/hooks/useWorktreeMenu";
import { focusIfHidden } from "@/lib/session-sidebar/focus";
import type { SidebarPanels } from "./useSidebarPanels";

type FilesFocusTarget = "project-button" | "project-list" | "file-search";

export function useSidebarFocus(panels: SidebarPanels) {
  const { stacked, sidebarTab, switchTab, filesFold, archiveView, setFilesSectionCollapsed, sessionsTabRef, filesTabRef, sessionsPanelRef } = panels;
  // The toolbar row's search button: always there and enabled, so focus has
  // somewhere to go when there are no tabs (selectedTabButton).
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const archiveBackRef = useRef<HTMLButtonElement>(null);
  // The files tab's project and worktree picker.
  const filesPickerRef = useRef<ProjectWorktreePickerHandle>(null);

  /**
   * The selected tab: focus has somewhere to go when the control it was on is
   * gone. With the files below the sessions there are no tabs (their refs are
   * null): the toolbar row's search button, always there and enabled.
   */
  const selectedTabButton = useCallback(
    () => (sessionsPanelRef.current?.hidden ? filesTabRef : sessionsTabRef).current ?? searchButtonRef.current,
    [filesTabRef, sessionsPanelRef, sessionsTabRef],
  );

  // A family's row where the tree shows it now (pinned, in its group, in the
  // recent list, or in the open archive view), else the selected tab.
  const familyRowButton = useCallback((rootId: string): HTMLElement | null => {
    const panel = sessionsPanelRef.current;
    for (const context of ["pinned", "group", "recent", "archive"]) {
      const key = CSS.escape(`session:${context}:${rootId}`);
      const button = panel?.querySelector<HTMLElement>(`[data-row-key="${key}"] .session-tree-main`);
      if (button && button.getClientRects().length > 0) return button;
    }
    return selectedTabButton();
  }, [selectedTabButton, sessionsPanelRef]);

  // A project's group header (its toggle), else the selected tab.
  const groupHeaderButton = useCallback((projectKey: string): HTMLElement | null => {
    const key = CSS.escape(`group:${projectKey}`);
    const button = sessionsPanelRef.current?.querySelector<HTMLElement>(`[data-row-key="${key}"] .session-tree-group-toggle`);
    return button && button.getClientRects().length > 0 ? button : selectedTabButton();
  }, [selectedTabButton, sessionsPanelRef]);

  // A project's archive header (its toggle), else the archive's Back, else the selected tab.
  const archiveHeaderButton = useCallback((projectKey: string | null): HTMLElement | null => {
    const key = projectKey === null ? null : CSS.escape(`archive:${projectKey}`);
    const button = key === null ? null : sessionsPanelRef.current?.querySelector<HTMLElement>(`[data-row-key="${key}"] .session-tree-group-toggle`);
    if (button && button.getClientRects().length > 0) return button;
    const back = archiveBackRef.current;
    return back && back.getClientRects().length > 0 ? back : selectedTabButton();
  }, [selectedTabButton, sessionsPanelRef]);

  // Opening the archive hides the tree that held focus (the footer link, a
  // menu's opener, the toast's View) and Back removes the archive's own
  // controls; while the view slides in or away, what it covers or what
  // leaves is inert first (focusIfHidden counts both). Focus that went with
  // them moves to the archive's Back button, then back to the footer link,
  // or to the tab when that row is not shown.
  const previousArchiveViewRef = useRef(archiveView);
  // Where closing the archive put focus: a fork opened from the archive
  // reveals its row and may take focus from there.
  const archiveCloseFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (previousArchiveViewRef.current === archiveView) return;
    previousArchiveViewRef.current = archiveView;
    if (archiveView) {
      focusIfHidden(archiveBackRef.current);
      return;
    }
    const footer = sessionsPanelRef.current?.querySelector<HTMLElement>('[data-row-key="footer-archived"] button');
    const target = footer && footer.getClientRects().length > 0 ? footer : selectedTabButton();
    focusIfHidden(target);
    if (target && document.activeElement === target) archiveCloseFocusRef.current = target;
  }, [archiveView, selectedTabButton, sessionsPanelRef]);

  // A layout switch (the setting from another window, the phone breakpoint)
  // removes the controls only one layout has (the tabs; the separator, the
  // files section's toggle and search) and may hide a panel. Focus that was
  // on one of them goes to the selected tab or the search button, not to
  // <body>; focus outside the sidebar (null here) is left alone. The window
  // losing focus (no relatedTarget, !document.hasFocus()) keeps the note:
  // the setting from another window arrives just then.
  const sidebarFocusRef = useRef<Element | null>(null);
  const previousStackedRef = useRef(stacked);
  useLayoutEffect(() => {
    if (previousStackedRef.current === stacked) return;
    previousStackedRef.current = stacked;
    const last = sidebarFocusRef.current;
    if (last && (!last.isConnected || last.getClientRects().length === 0)) focusIfHidden(selectedTabButton());
  }, [stacked, selectedTabButton]);
  const onRootFocus = (event: FocusEvent<HTMLDivElement>) => { sidebarFocusRef.current = event.target; };
  const onRootBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (event.relatedTarget === null && !document.hasFocus()) return;
    if (!event.currentTarget.contains(event.relatedTarget)) sidebarFocusRef.current = null;
  };

  // Focus to hand to the files once they show (revealFiles): the control
  // that asked was in the sessions tab, which hides with its focus, or the
  // files section was folded. A request also counts when the files already
  // show (below the sessions), hence the counter.
  const filesFocusRef = useRef<FilesFocusTarget | null>(null);
  const [filesFocusRequest, setFilesFocusRequest] = useState(0);
  // Everything that goes to the files goes through here: the files tab, or
  // the files section below the sessions, opened (and saved so) if folded.
  // The focus follows once they show.
  const revealFiles = useCallback((focusTarget: FilesFocusTarget) => {
    filesFocusRef.current = focusTarget;
    setFilesFocusRequest((count) => count + 1);
    if (stacked) setFilesSectionCollapsed(false);
    else switchTab("files");
  }, [setFilesSectionCollapsed, stacked, switchTab]);
  // Once the files show, the project button takes the focus, or its menu
  // opens below it (the menu takes the focus: its filter or first project),
  // or the file search field does. Below the sessions they may show already:
  // the request counter runs it all the same. An unfolding section is not
  // shown yet: its button is still below the sidebar's edge, where the
  // project menu would be placed.
  const filesShown = stacked ? filesFold.open : sidebarTab === "files";
  useEffect(() => {
    const target = filesFocusRef.current;
    if (!target || !filesShown) return;
    filesFocusRef.current = null;
    if (target === "project-list") filesPickerRef.current?.openMenu("project");
    else if (target === "file-search") document.getElementById("file-search-input")?.focus({ preventScroll: true });
    else filesPickerRef.current?.button("project")?.focus({ preventScroll: true });
  }, [filesShown, filesFocusRequest]);

  return {
    searchButtonRef,
    archiveBackRef,
    filesPickerRef,
    archiveCloseFocusRef,
    sidebarFocusRef,
    onRootFocus,
    onRootBlur,
    selectedTabButton,
    familyRowButton,
    groupHeaderButton,
    archiveHeaderButton,
    revealFiles,
  };
}

export type SidebarFocus = ReturnType<typeof useSidebarFocus>;
