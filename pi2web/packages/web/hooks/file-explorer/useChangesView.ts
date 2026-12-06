// How the changed files show: a flat list or a folder tree (remembered in the browser), and the
// folders folded in the tree. Folders stay open unless folded here, so a refresh or a newly
// changed folder never folds them.
import { useCallback, useEffect, useState } from "react";
import { withPath } from "@/lib/files/file-explorer";
import { loadChangesViewMode, saveChangesViewMode, type ChangesViewMode } from "@/lib/session-sidebar/sidebar-prefs";

export function useChangesView() {
  const [mode, setMode] = useState<ChangesViewMode>("list");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setMode(loadChangesViewMode());
  }, []);

  const toggleMode = useCallback(() => {
    setMode((previous) => {
      const next: ChangesViewMode = previous === "list" ? "tree" : "list";
      saveChangesViewMode(next);
      return next;
    });
  }, []);
  const toggleFolder = useCallback((path: string, open: boolean) => setCollapsed((previous) => withPath(previous, path, !open)), []);

  return { mode, toggleMode, collapsed, toggleFolder };
}

export type ChangesView = ReturnType<typeof useChangesView>;
