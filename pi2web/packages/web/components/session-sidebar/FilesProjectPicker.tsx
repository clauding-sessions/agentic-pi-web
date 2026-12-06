import type { FolderPicker } from "@/hooks/session-sidebar/useFolderPicker";
import type { SidebarCwd } from "@/hooks/session-sidebar/useSidebarCwd";
import type { SidebarFocus } from "@/hooks/session-sidebar/useSidebarFocus";
import type { SidebarTree } from "@/hooks/session-sidebar/useSidebarTree";
import { useI18n } from "@/hooks/useI18n";
import type { NewSessionContext, NewSessionTarget } from "@/lib/sessions/new-session-context";
import { ProjectWorktreePicker } from "@/components/ProjectWorktreePicker";

interface Props {
  stacked: boolean;
  isMobile: boolean;
  sidebarCwd: SidebarCwd;
  focus: SidebarFocus;
  folderPicker: FolderPicker;
  tree: SidebarTree;
  newSessionContext: NewSessionContext | null;
  initialSessionId?: string | null;
  onPick: (target: NewSessionTarget) => void;
}

/**
 * The project and worktree in use: the same picker as the bar above a
 * fresh composer, as two boxes, side by side below the sessions, one under
 * the other in the files tab (the same instance: a layout switch never
 * remounts it). Its worktree box shows only at the top of a git checkout
 * (repo subdirs keep their own project identity, so switching from them
 * would jump projects); a disabled box says why in a subdirectory, and a
 * folder outside git has none. The list comes from the loaded project (not
 * just its forCwd), so switching between worktrees of one project keeps the
 * box instead of flickering while it refetches.
 */
export function FilesProjectPicker({ stacked, isMobile, sidebarCwd, focus, folderPicker, tree, newSessionContext, initialSessionId, onPick }: Props) {
  const { t } = useI18n();
  const { homeDir, restoredRef, inactiveWorktreeSelector } = sidebarCwd;
  const { refreshWorktrees, createWorktree, removeWorktree } = sidebarCwd.worktrees;
  return (
    <ProjectWorktreePicker
      handleRef={focus.filesPickerRef}
      layout={stacked ? "row" : "stacked"}
      context={newSessionContext ?? { project: null, worktrees: null, currentWorktreePath: null, projects: tree.projectChoiceList }}
      mobile={isMobile}
      label={t("sidebar.projectAndWorktree")}
      placeholder={initialSessionId && !restoredRef.current ? "" : t("sidebar.selectProject")}
      homeDir={homeDir}
      projectActivity={tree.projectActivity}
      worktreeHint={inactiveWorktreeSelector}
      newWorktreeTitle={t("sidebar.createWorktreeTitle")}
      onPick={onPick}
      onUseDefaultDirectory={() => { void folderPicker.handleDefaultCwd(); }}
      onOpenFolder={folderPicker.handleCustomPathClick}
      onRefreshWorktrees={refreshWorktrees}
      onCreateWorktree={createWorktree}
      onRemoveWorktree={removeWorktree}
    />
  );
}
