// The files' keys (components/session-sidebar/FileKeys.tsx) and the explorer
// state they act on: upload, new folder, refresh, ignored files, the changes
// view and the file search.
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { FileExplorerHandle } from "@/lib/files/file-explorer";
import { handOffDisabledKeyFocus } from "@/lib/session-sidebar/focus";
import { saveShowIgnoredFiles } from "@/lib/session-sidebar/sidebar-prefs";
import type { SidebarFocus } from "./useSidebarFocus";
import type { SidebarPanels } from "./useSidebarPanels";
import type { SidebarPrefs } from "./useSidebarPrefs";

interface Options {
  /** The folder the explorer lists; without one the keys wait, disabled. */
  explorerCwd: string | null;
  explorerRefreshKey: number | undefined;
  onExplorerRefresh?: () => void;
  prefs: SidebarPrefs;
  panels: SidebarPanels;
  focus: SidebarFocus;
  setFileSearchOpen: Dispatch<SetStateAction<boolean>>;
}

export function useFileKeys({ explorerCwd, explorerRefreshKey, onExplorerRefresh, prefs, panels, focus, setFileSearchOpen }: Options) {
  const { showIgnoredFiles, setShowIgnoredFiles } = prefs;
  const { stacked, filesCollapsed, setFilesSectionCollapsed } = panels;
  const { sidebarFocusRef, selectedTabButton, revealFiles } = focus;
  const [explorerKey, setExplorerKey] = useState(0);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [changesCount, setChangesCount] = useState(0);
  const [changesCollapsed, setChangesCollapsed] = useState(true);
  const [refreshDone, setRefreshDone] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileExplorerRef = useRef<FileExplorerHandle>(null);
  const uploadButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (explorerRefreshKey !== undefined) setExplorerKey((k) => k + 1);
  }, [explorerRefreshKey]);

  // The changes view's key turns disabled once nothing is changed (a
  // commit, a revert), under a keyboard user too. The browser blurs it to
  // the page only at its next rendering update (current Chromium), after
  // this effect, and that blur clears the root's note, so nothing would try
  // again: while the note still names the key, its focus goes now to the
  // nearest key still enabled (the file search after it below the
  // sessions, the ignored-files switch before it in the tab).
  const changesKeyRef = useRef<HTMLButtonElement>(null);
  const changesKeyDisabled = !explorerCwd || changesCount === 0;
  useLayoutEffect(() => {
    const key = changesKeyRef.current;
    if (!changesKeyDisabled || !key || sidebarFocusRef.current !== key) return;
    handOffDisabledKeyFocus(document, key, selectedTabButton());
  }, [changesKeyDisabled, selectedTabButton, sidebarFocusRef]);

  // Picked from the upload menu's click, so the browser still opens its file dialog.
  const pickUpload = (kind: "files" | "folder") => {
    // The upload's progress and summary are the tree's: a folded section opens.
    if (stacked && filesCollapsed) setFilesSectionCollapsed(false);
    fileExplorerRef.current?.openUploadPicker(kind);
  };

  const createFolder = () => {
    if (stacked && filesCollapsed) setFilesSectionCollapsed(false);
    // The new folder's row is in the tree: the changes view gives way.
    setChangesCollapsed(true);
    fileExplorerRef.current?.createFolder();
  };

  const refresh = () => {
    if (onExplorerRefresh) onExplorerRefresh();
    else setExplorerKey((k) => k + 1);
    setRefreshDone(true);
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => setRefreshDone(false), 2000);
  };

  const toggleIgnoredFiles = () => {
    const next = !showIgnoredFiles;
    setShowIgnoredFiles(next);
    saveShowIgnoredFiles(next);
  };

  const toggleChanges = () => {
    // Below the sessions this key is in the header row, there while the
    // section is folded too: a folded section opens on the changes.
    if (stacked && filesCollapsed) {
      setFilesSectionCollapsed(false);
      setChangesCollapsed(false);
      return;
    }
    setChangesCollapsed((collapsed) => !collapsed);
  };

  // The files section's own search key, below the sessions.
  const toggleFileSearch = () => {
    // Folded, the section opens first, with the field open and focused.
    if (filesCollapsed) {
      setFileSearchOpen(true);
      revealFiles("file-search");
      return;
    }
    setFileSearchOpen((open) => !open);
  };

  return {
    explorerKey,
    uploadBusy,
    setUploadBusy,
    changesCount,
    setChangesCount,
    changesCollapsed,
    changesKeyDisabled,
    showIgnoredFiles,
    refreshDone,
    fileExplorerRef,
    uploadButtonRef,
    changesKeyRef,
    pickUpload,
    createFolder,
    refresh,
    toggleIgnoredFiles,
    toggleChanges,
    toggleFileSearch,
  };
}

export type FileKeys = ReturnType<typeof useFileKeys>;
