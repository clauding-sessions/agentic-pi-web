// The sidebar's view choices this browser keeps (lib/sidebar-prefs.ts): the
// tab, the folded files section, the ignored files, the groups' and
// sections' folds, the list's order. They start as the server renders them
// and are put back from browser storage after hydration.
import { useCallback, useEffect, useState } from "react";
import type { RecentSection, SidebarListMode } from "@/lib/session-tree/types";
import {
  forgetRetiredSidebarKeys,
  loadArchiveCollapsed,
  loadFilesCollapsed,
  loadGroupExpansion,
  loadListMode,
  loadPinnedCollapsed,
  loadRecentCollapsed,
  loadShowIgnoredFiles,
  loadSidebarTab,
  type SidebarTab,
} from "@/lib/sidebar-prefs";
import { loadWorkflowRunsExpanded, saveWorkflowRunsExpanded } from "@/lib/sidebar-storage";

export function useSidebarPrefs() {
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("sessions");
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const [showIgnoredFiles, setShowIgnoredFiles] = useState(false);
  // Project groups' explicit expand/collapse choices (saved), and the pinned section.
  const [groupExpansion, setGroupExpansion] = useState<Readonly<Record<string, boolean>>>({});
  const [pinnedCollapsed, setPinnedCollapsed] = useState(false);
  // The list by project (groups) or by date across projects, and the date
  // sections folded there; both per browser.
  const [listMode, setListMode] = useState<SidebarListMode>("projects");
  const [recentCollapsed, setRecentCollapsed] = useState<readonly RecentSection[]>([]);
  // True once the mount effect below has put the browser's folds back: set
  // in the same batch, so a render that has it has them too.
  const [sidebarPrefsRestored, setSidebarPrefsRestored] = useState(false);
  // The archive view's folded projects, per browser (lib/sidebar-prefs.ts).
  const [archiveCollapsed, setArchiveCollapsed] = useState<readonly string[]>([]);

  // Browser storage is unavailable during server rendering. Restore the
  // sidebar preferences after hydration: read in a state initializer, a saved
  // Files tab would make the first client render differ from the server's
  // HTML (a hydration error, and the server markup thrown away). The group
  // choices load before the retired keys go: the old ones move to v2 then.
  useEffect(() => {
    const tab = loadSidebarTab();
    if (tab !== "sessions") setSidebarTab(tab);
    const groups = loadGroupExpansion();
    if (Object.keys(groups).length > 0) setGroupExpansion(groups);
    if (loadPinnedCollapsed()) setPinnedCollapsed(true);
    if (loadListMode() === "recent") setListMode("recent");
    const recentFolds = loadRecentCollapsed();
    if (recentFolds.length > 0) setRecentCollapsed(recentFolds);
    const archiveFolds = loadArchiveCollapsed();
    if (archiveFolds.length > 0) setArchiveCollapsed(archiveFolds);
    if (loadFilesCollapsed()) setFilesCollapsed(true);
    if (loadShowIgnoredFiles()) setShowIgnoredFiles(true);
    setSidebarPrefsRestored(true);
    forgetRetiredSidebarKeys();
  }, []);

  // [agentic-fork] Projects whose "Workflow runs" are unfolded (folded by default); remembered in this browser.
  const [workflowRunsExpanded, setWorkflowRunsExpanded] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const saved = loadWorkflowRunsExpanded();
    if (saved) setWorkflowRunsExpanded(new Set(saved));
  }, []);
  const toggleWorkflowRuns = useCallback((projectKey: string) => {
    setWorkflowRunsExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(projectKey)) next.delete(projectKey);
      else next.add(projectKey);
      saveWorkflowRunsExpanded(next);
      return next;
    });
  }, []);

  return {
    sidebarTab, setSidebarTab,
    filesCollapsed, setFilesCollapsed,
    showIgnoredFiles, setShowIgnoredFiles,
    groupExpansion, setGroupExpansion,
    pinnedCollapsed, setPinnedCollapsed,
    listMode, setListMode,
    recentCollapsed, setRecentCollapsed,
    archiveCollapsed, setArchiveCollapsed,
    sidebarPrefsRestored,
    workflowRunsExpanded, toggleWorkflowRuns,
  };
}

export type SidebarPrefs = ReturnType<typeof useSidebarPrefs>;
