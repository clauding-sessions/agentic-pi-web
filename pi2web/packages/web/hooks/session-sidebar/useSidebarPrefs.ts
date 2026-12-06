// The sidebar's view choices this browser keeps (lib/session-sidebar/sidebar-prefs.ts): the
// tab, the folded files section, the ignored files, the groups' and
// sections' folds, the list's order. Each is read from browser storage as the sidebar mounts.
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
} from "@/lib/session-sidebar/sidebar-prefs";
import { loadWorkflowRunsExpanded, saveWorkflowRunsExpanded } from "@/lib/session-sidebar/sidebar-storage";

export function useSidebarPrefs() {
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>(() => loadSidebarTab());
  const [filesCollapsed, setFilesCollapsed] = useState(() => loadFilesCollapsed());
  const [showIgnoredFiles, setShowIgnoredFiles] = useState(() => loadShowIgnoredFiles());
  // Project groups' explicit expand/collapse choices (saved), and the pinned section.
  const [groupExpansion, setGroupExpansion] = useState<Readonly<Record<string, boolean>>>(() => loadGroupExpansion());
  const [pinnedCollapsed, setPinnedCollapsed] = useState(() => loadPinnedCollapsed());
  // The list by project (groups) or by date across projects, and the date
  // sections folded there; both per browser.
  const [listMode, setListMode] = useState<SidebarListMode>(() => loadListMode());
  const [recentCollapsed, setRecentCollapsed] = useState<readonly RecentSection[]>(() => loadRecentCollapsed());
  // The archive view's folded projects, per browser (lib/session-sidebar/sidebar-prefs.ts).
  const [archiveCollapsed, setArchiveCollapsed] = useState<readonly string[]>(() => loadArchiveCollapsed());

  // The group choices above have loaded, so the old keys have moved to v2: they can go.
  useEffect(() => {
    forgetRetiredSidebarKeys();
  }, []);

  // [agentic-fork] Projects whose "Workflow runs" are unfolded (folded by default); remembered in this browser.
  const [workflowRunsExpanded, setWorkflowRunsExpanded] = useState<ReadonlySet<string>>(() => new Set(loadWorkflowRunsExpanded() ?? []));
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
    workflowRunsExpanded, toggleWorkflowRuns,
  };
}

export type SidebarPrefs = ReturnType<typeof useSidebarPrefs>;
