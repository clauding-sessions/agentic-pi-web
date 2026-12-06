// What a project's group offers besides folding: its pin and name, its place
// in the list (a drop, Move up/down), and the ways to open it elsewhere (the
// files, a new browser tab, the OS file manager).
import { useCallback } from "react";
import { MAX_SESSION_UI_IDS_PER_REQUEST, type ProjectMovePosition, type SessionUiStateRequest } from "@pi2web/shared/ui-state";
import { newSessionTargetForProject } from "@/lib/sessions/new-session-context";
import { newSessionDeepLink } from "@/lib/navigation/session-links";
import type { SidebarProject } from "@/lib/session-tree/types";
import type { FileManager } from "./useFileManager";
import type { FocusAfterCommit } from "./useFocusAfterCommit";
import type { SidebarCwd } from "./useSidebarCwd";
import type { SidebarFocus } from "./useSidebarFocus";
import type { ShowToast } from "./useSidebarToasts";
import type { SidebarTree } from "./useSidebarTree";

interface Options {
  tree: SidebarTree;
  sidebarCwd: SidebarCwd;
  focus: SidebarFocus;
  applyUiState: (request: SessionUiStateRequest) => Promise<boolean>;
  revealGroup: (projectKey: string) => void;
  fileManager: FileManager;
  showToast: ShowToast;
  focusAfterCommit: FocusAfterCommit;
}

export function useProjectActions({ tree, sidebarCwd, focus, applyUiState, revealGroup, fileManager, showToast, focusAfterCommit }: Options) {
  const { model, projectByKey } = tree;
  const { selectedCwd, setSelectedCwd } = sidebarCwd;
  const { revealFiles, groupHeaderButton } = focus;

  // A drop, or Move up/down: the project goes next to another of its band.
  // Its band's projects without a place are saved first, top to bottom, so
  // it lands where the user saw it; past one request's worth (a full list, a
  // move before the first save), the bottom ones, which land where they
  // show. The moved group is then scrolled into view (a drop past a tall
  // group, a keyboard move); kept mounted until then, it is still there for
  // the menu to give focus back to.
  const moveProject = useCallback((projectKey: string, anchorKey: string, position: ProjectMovePosition) => {
    const project = projectByKey.get(projectKey);
    const anchor = projectByKey.get(anchorKey);
    // Pinned or unpinned in another window meanwhile: a move never crosses bands.
    if (!project || !anchor || project === anchor || project.pinned !== anchor.pinned) return;
    const add = model.unorderedKeysByBand[project.pinned ? "pinned" : "other"].slice(-MAX_SESSION_UI_IDS_PER_REQUEST);
    void applyUiState({ action: "move-project", projectKey, anchorKey, position, add });
    revealGroup(projectKey);
  }, [applyUiState, model.unorderedKeysByBand, projectByKey, revealGroup]);

  const setProjectPinned = (project: SidebarProject, pinned: boolean) => {
    void applyUiState({ action: "pin-project", projectKey: project.key, root: project.root, pinned });
  };

  // An unpinned empty group's "Pin to keep".
  const pinEmptyGroup = (project: SidebarProject) => {
    setProjectPinned(project, true);
    // The button goes with the pin: its group's header takes the focus.
    focusAfterCommit(() => groupHeaderButton(project.key));
  };

  const resetProjectName = (project: SidebarProject) => {
    void applyUiState({ action: "rename-project", projectKey: project.key, name: null });
  };

  // "Open in Files" of another project is a deliberate project switch, the
  // same as choosing it in the files' project list.
  const openProjectInFiles = (project: SidebarProject) => {
    if (!project.current) setSelectedCwd(project.root);
    revealFiles("project-button");
  };

  const openProjectInNewTab = (project: SidebarProject) => {
    const { cwd } = newSessionTargetForProject(project, selectedCwd);
    // Navigation only, synchronous in the menu action so the browser permits it.
    window.open(newSessionDeepLink(cwd), "_blank", "noopener,noreferrer");
  };

  const openProjectInFileManager = (project: SidebarProject) => {
    void fileManager.openInFileManager({ cwd: project.root }).then((error) => {
      if (error) showToast(error);
    });
  };

  const openOtherProject = () => {
    revealFiles("project-list");
  };

  return {
    moveProject,
    setProjectPinned,
    pinEmptyGroup,
    resetProjectName,
    openProjectInFiles,
    openProjectInNewTab,
    openProjectInFileManager,
    openOtherProject,
  };
}

export type ProjectActions = ReturnType<typeof useProjectActions>;
