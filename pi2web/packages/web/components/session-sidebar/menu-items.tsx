// The entries of the sidebar's one menu (SidebarMenus.tsx) for a session row
// and a project's group, and the delete question a menu turns into.
import type { ReactNode } from "react";
import type { ArchiveActions } from "@/hooks/session-sidebar/useArchiveActions";
import type { BulkDelete } from "@/hooks/session-sidebar/useBulkDelete";
import type { FileManager } from "@/hooks/session-sidebar/useFileManager";
import type { ProjectActions } from "@/hooks/session-sidebar/useProjectActions";
import type { RowEditing } from "@/hooks/session-sidebar/useRowEditing";
import type { SidebarMenuController } from "@/hooks/session-sidebar/useSidebarMenu";
import type { SidebarTree } from "@/hooks/session-sidebar/useSidebarTree";
import type { TreeFolds } from "@/hooks/session-sidebar/useTreeFolds";
import type { Translate } from "@/lib/i18n/types";
import { runSessionAction, type SessionRowHandlers } from "@/lib/session-sidebar/row-actions";
import type { SessionRow } from "@/lib/session-sidebar/types";
import { familiesToDelete } from "@/lib/session-tree/archive";
import { isGroupExpanded } from "@/lib/session-tree/families";
import { adjacentProjectMove } from "@/lib/session-tree/layout";
import type { SidebarProject } from "@/lib/session-tree/types";
import { projectNameMenuEntries, sessionMenuEntries, type SessionMenuActionId } from "@/lib/session-sidebar/sidebar-actions";
import { SidebarMenuQuestion } from "@/components/SidebarMenu";
import type { SidebarMenuItem } from "@/components/SidebarMenuSurface";
import {
  ArchiveIcon,
  ChevronIcon,
  DotIcon,
  DotOutlineIcon,
  FolderIcon,
  FolderOpenIcon,
  ForkIcon,
  MessageIcon,
  OpenInNewTabIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  RestoreIcon,
  TrashIcon,
} from "@/components/SidebarIcons";

/** Everything the menus' entries act on: the sidebar's hooks. */
export interface MenuContext {
  t: Translate;
  /** A phone: the menu is a sheet, and so is its question. */
  isMobile: boolean;
  menu: SidebarMenuController;
  tree: SidebarTree;
  folds: TreeFolds;
  editing: RowEditing;
  projectActions: ProjectActions;
  fileManager: FileManager;
  archive: ArchiveActions;
  bulk: BulkDelete;
  rowHandlers: SessionRowHandlers;
  pickUpload: (kind: "files" | "folder") => void;
}

const SESSION_ACTION_LABEL_KEYS: Record<SessionMenuActionId, string> = {
  "open-new-tab": "sidebar.openInNewTab",
  "insert-into-chat": "sidebar.insertIntoChat",
  pin: "sidebar.pin",
  unpin: "sidebar.unpin",
  rename: "sidebar.rename",
  fork: "sidebar.fork",
  "mark-read": "sidebar.markRead",
  "mark-unread": "sidebar.markUnread",
  archive: "sidebar.archive",
  unarchive: "sidebar.unarchive",
  delete: "sidebar.delete",
};

function sessionActionIcon(id: SessionMenuActionId): ReactNode {
  switch (id) {
    case "open-new-tab": return <OpenInNewTabIcon />;
    case "insert-into-chat": return <MessageIcon />;
    case "pin": return <PinIcon />;
    case "unpin": return <PinOffIcon />;
    case "rename": return <PencilIcon />;
    case "fork": return <ForkIcon />;
    case "mark-read": return <DotOutlineIcon />;
    case "mark-unread": return <DotIcon />;
    case "archive": return <ArchiveIcon />;
    case "unarchive": return <RestoreIcon />;
    case "delete": return <TrashIcon />;
  }
}

export function sessionMenuItems({ t, rowHandlers }: MenuContext, row: SessionRow): SidebarMenuItem[] {
  return sessionMenuEntries(row.context, row.status).map((entry, index) => {
    if (entry.kind === "separator") return { type: "separator", id: `separator-${index}` };
    const label = t(SESSION_ACTION_LABEL_KEYS[entry.id]);
    return {
      type: "item",
      id: entry.id,
      label: entry.id === "delete" ? `${label}…` : label,
      icon: sessionActionIcon(entry.id),
      shortcut: entry.shortcut,
      danger: entry.id === "delete",
      disabled: entry.disabledReason !== undefined,
      disabledReason: entry.disabledReason === "running" ? t("sidebar.cannotArchiveRunning") : undefined,
      onSelect: ({ shiftKey }) => runSessionAction(entry.id, row, shiftKey, rowHandlers),
    };
  });
}

export function groupMenuItems(ctx: MenuContext, project: SidebarProject, olderCount: number): SidebarMenuItem[] {
  const { t, tree, folds, editing, projectActions, fileManager, archive, bulk, menu } = ctx;
  const { model, shownGroupExpansion } = tree;
  const archivedCount = tree.archiveIndex.countByProject.get(project.key) ?? 0;
  const deletable = familiesToDelete(tree.treeSelectionInput, project.key);
  // Within the project's band; disabled at its edges.
  const up = adjacentProjectMove(model.projects, project.key, "up");
  const down = adjacentProjectMove(model.projects, project.key, "down");
  const nameItems = projectNameMenuEntries(project).map((id): SidebarMenuItem => (id === "rename-project" ? {
    type: "item",
    id,
    label: t("sidebar.renameProject"),
    icon: <PencilIcon />,
    onSelect: () => editing.startProjectRename(project),
  } : {
    type: "item",
    id,
    label: t("sidebar.resetProjectName"),
    icon: <RestoreIcon />,
    onSelect: () => projectActions.resetProjectName(project),
  }));
  // Three groups, by what they act on: the project itself, its place in the
  // list, its sessions (Delete all last, in red).
  return [
    {
      type: "item",
      id: "pin-project",
      label: t(project.pinned ? "sidebar.unpinProject" : "sidebar.pinProject"),
      icon: project.pinned ? <PinOffIcon /> : <PinIcon />,
      onSelect: () => projectActions.setProjectPinned(project, !project.pinned),
    },
    ...nameItems,
    {
      type: "item",
      id: "open-in-files",
      label: t("sidebar.openInFilesTab"),
      icon: <FolderIcon />,
      onSelect: () => projectActions.openProjectInFiles(project),
    },
    {
      type: "item",
      id: "open-new-tab",
      label: t("sidebar.openInNewTab"),
      icon: <OpenInNewTabIcon />,
      shortcut: "T",
      onSelect: () => projectActions.openProjectInNewTab(project),
    },
    ...(!fileManager.available ? [] : [{
      type: "item" as const,
      id: "open-in-file-manager",
      label: fileManager.label,
      icon: <FolderOpenIcon />,
      onSelect: () => projectActions.openProjectInFileManager(project),
    }]),
    { type: "separator", id: "separator-layout" },
    {
      type: "item",
      id: "move-up",
      label: t("sidebar.moveProjectUp"),
      icon: <ChevronIcon className="sidebar-icon-up" />,
      disabled: up === null,
      onSelect: () => { if (up) projectActions.moveProject(project.key, up.anchorKey, up.position); },
    },
    {
      type: "item",
      id: "move-down",
      label: t("sidebar.moveProjectDown"),
      icon: <ChevronIcon className="sidebar-icon-down" />,
      disabled: down === null,
      onSelect: () => { if (down) projectActions.moveProject(project.key, down.anchorKey, down.position); },
    },
    {
      // This project open, every other one closed.
      type: "item",
      id: "collapse-others",
      label: t("sidebar.collapseOtherGroups"),
      icon: <ChevronIcon />,
      disabled: model.projects.every((other) => isGroupExpanded(other, shownGroupExpansion) === (other.key === project.key)),
      onSelect: () => folds.setAllGroupsExpanded((other) => other.key === project.key),
    },
    {
      type: "item",
      id: "expand-all",
      label: t("sidebar.expandAllGroups"),
      icon: <ChevronIcon className="sidebar-icon-down" />,
      disabled: model.projects.every((other) => isGroupExpanded(other, shownGroupExpansion)),
      onSelect: () => folds.setAllGroupsExpanded(() => true),
    },
    { type: "separator", id: "separator-sessions" },
    {
      type: "item",
      id: "archive-older",
      label: t("sidebar.archiveOlderThanWeek", { count: olderCount }),
      icon: <ArchiveIcon />,
      disabled: olderCount === 0,
      onSelect: () => bulk.archiveOlderSessions(project),
    },
    {
      type: "item",
      id: "view-archived",
      label: t("sidebar.viewArchived", { count: archivedCount }),
      icon: <ArchiveIcon />,
      disabled: archivedCount === 0,
      onSelect: () => archive.openArchiveView(project.key),
    },
    {
      type: "item",
      id: "delete-all",
      label: t("sidebar.deleteProjectSessions", { count: deletable.ids.length }),
      icon: <TrashIcon />,
      danger: true,
      disabled: deletable.ids.length === 0,
      onSelect: ({ keepOpen }) => {
        keepOpen();
        menu.askProjectDelete(project.key, true);
      },
    },
  ];
}

// A menu's delete question (a project's "Delete all sessions…", the
// archive's deletes); its counts are live.
export function deleteQuestionBody({ t, isMobile }: MenuContext, { heading, headingTitle, notes, count, onConfirm, onCancel }: {
  heading: string;
  headingTitle?: string;
  notes: string[];
  count: number;
  onConfirm: () => void;
  onCancel: () => void;
}): ReactNode {
  return (
    <SidebarMenuQuestion
      heading={heading}
      headingTitle={headingTitle}
      notes={notes}
      confirmLabel={t("sidebar.deleteCount", { count })}
      confirmDisabled={count === 0}
      cancelLabel={t("sidebar.cancel")}
      sheet={isMobile}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

export function projectDeleteBody(ctx: MenuContext, project: SidebarProject): ReactNode {
  const { t, tree, bulk, menu } = ctx;
  const { ids, running } = familiesToDelete(tree.treeSelectionInput, project.key);
  return deleteQuestionBody(ctx, {
    heading: t("sidebar.deleteProjectSessionsHeading", { name: project.name }),
    headingTitle: project.root,
    notes: [
      t("sidebar.deleteProjectSessionsMessage"),
      ...(running > 0 ? [t("sidebar.deleteProjectSessionsRunning", { count: running })] : []),
    ],
    count: ids.length,
    onConfirm: () => bulk.deleteAllProjectSessions(project),
    onCancel: () => menu.askProjectDelete(project.key, false),
  });
}
