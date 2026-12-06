// The list's view choices as the user makes them: groups, the pinned
// section, date sections and archived projects folded or open, "show more",
// and Sort by date. They only change the view: none moves the cwd.
import { useCallback } from "react";
import { isGroupExpanded } from "@/lib/session-tree/families";
import { showLessFamilies, showMoreFamilies } from "@/lib/session-tree/show-more";
import { PINNED_MORE_KEY, type RecentSection, type SidebarListMode, type SidebarProject } from "@/lib/session-tree/types";
import { saveArchiveCollapsed, saveListMode, savePinnedCollapsed, saveRecentCollapsed, withNewestGroupChoices } from "@/lib/session-sidebar/sidebar-prefs";
import type { SidebarPanels } from "./useSidebarPanels";
import type { SidebarPrefs } from "./useSidebarPrefs";
import type { SidebarTree } from "./useSidebarTree";

export function useTreeFolds(prefs: SidebarPrefs, tree: SidebarTree, panels: SidebarPanels, revealSelectedAgain: () => void) {
  const { groupExpansion, pinnedCollapsed, setPinnedCollapsed, listMode, setListMode, recentCollapsed, setRecentCollapsed, archiveCollapsed, setArchiveCollapsed } = prefs;
  const { model, projectByKey, archiveGroups, shownGroupExpansion, saveGroupChoices, setMoreShown } = tree;
  const { stacked, sidebarTab, archiveView, setArchiveView, switchTab } = panels;

  // Every group at once: a group's menu, or Alt+click on its header.
  const setAllGroupsExpanded = useCallback((expanded: (project: SidebarProject) => boolean) => {
    const choices = Object.fromEntries(model.projects.map((project) => [project.key, expanded(project)]));
    saveGroupChoices(withNewestGroupChoices(groupExpansion, choices), null);
  }, [groupExpansion, model.projects, saveGroupChoices]);

  // Expanding or collapsing a group only changes the view: it never moves the
  // cwd (picking a project does that, in the files tab). With Alt, every
  // group follows the one clicked, as in a Finder outline.
  const handleToggleGroup = useCallback((projectKey: string, all: boolean) => {
    const project = projectByKey.get(projectKey);
    if (!project) return;
    const expanded = !isGroupExpanded(project, shownGroupExpansion);
    if (all) {
      setAllGroupsExpanded(() => expanded);
      return;
    }
    saveGroupChoices(withNewestGroupChoices(groupExpansion, { [projectKey]: expanded }), [projectKey]);
  }, [groupExpansion, projectByKey, saveGroupChoices, setAllGroupsExpanded, shownGroupExpansion]);

  // The window a click opens is the one its row offers now (`nextShown`):
  // decided at the click, by position, so a row that turns selected, unread
  // or running later never shifts it.
  const handleShowMore = useCallback((key: string) => {
    const row = model.rows.find((item) => (item.kind === "group-more" && item.projectKey === key)
      || (item.kind === "pinned-more" && key === PINNED_MORE_KEY));
    if (row?.kind !== "group-more" && row?.kind !== "pinned-more") return;
    setMoreShown((prev) => showMoreFamilies(prev, key, row.nextShown));
  }, [model.rows, setMoreShown]);
  const handleShowLess = useCallback((key: string) => {
    setMoreShown((prev) => showLessFamilies(prev, key));
  }, [setMoreShown]);

  // The toolbar's Sort by date: the list switches between project groups and
  // the recent list, and the open session's row is brought into view in the
  // list it switched to, as when it was opened. Its cell is always there, so
  // the row's widths never change with the view: on the files tab or over
  // the archive view it shows the session list, as the recent one (as the
  // search opens the sessions' where the files have none to offer).
  const handleToggleListMode = () => {
    const listInView = (stacked || sidebarTab === "sessions") && !archiveView;
    const next: SidebarListMode = listInView && listMode === "recent" ? "projects" : "recent";
    if (!listInView) {
      switchTab("sessions");
      if (archiveView) setArchiveView(false);
    }
    setListMode(next);
    saveListMode(next);
    revealSelectedAgain();
  };
  const handleToggleRecentSection = (section: RecentSection) => {
    const next = recentCollapsed.includes(section)
      ? recentCollapsed.filter((item) => item !== section)
      : [...recentCollapsed, section];
    setRecentCollapsed(next);
    saveRecentCollapsed(next);
  };

  const handleTogglePinned = () => {
    const next = !pinnedCollapsed;
    setPinnedCollapsed(next);
    savePinnedCollapsed(next);
    // Folded, the pinned section drops its "show more" window as a group does.
    if (next) setMoreShown((shown) => showLessFamilies(shown, PINNED_MORE_KEY));
  };

  // Folding the archive's projects: one header, or (Alt+click, the bar's
  // menu) every one of them. Saved per browser, the newest choice last.
  const saveArchiveFolds = useCallback((next: readonly string[]) => {
    setArchiveCollapsed(next);
    saveArchiveCollapsed(next);
  }, [setArchiveCollapsed]);
  const setAllArchiveGroupsExpanded = useCallback((expanded: boolean) => {
    const keys = archiveGroups.map((row) => row.project.key);
    const others = archiveCollapsed.filter((key) => !keys.includes(key));
    saveArchiveFolds(expanded ? others : [...others, ...keys]);
  }, [archiveCollapsed, archiveGroups, saveArchiveFolds]);
  const handleToggleArchiveGroup = useCallback((projectKey: string, all: boolean) => {
    const expanded = archiveCollapsed.includes(projectKey);
    if (all) {
      setAllArchiveGroupsExpanded(expanded);
      return;
    }
    const others = archiveCollapsed.filter((key) => key !== projectKey);
    saveArchiveFolds(expanded ? others : [...others, projectKey]);
  }, [archiveCollapsed, saveArchiveFolds, setAllArchiveGroupsExpanded]);

  return {
    setAllGroupsExpanded,
    handleToggleGroup,
    handleShowMore,
    handleShowLess,
    handleToggleListMode,
    handleToggleRecentSection,
    handleTogglePinned,
    saveArchiveFolds,
    setAllArchiveGroupsExpanded,
    handleToggleArchiveGroup,
  };
}

export type TreeFolds = ReturnType<typeof useTreeFolds>;
