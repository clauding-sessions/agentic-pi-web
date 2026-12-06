// The entries of the archive's menus (an archived project's header ⋯, the
// archive bar's ⋯) and of the Upload key's, for SidebarMenus.tsx.
import type { ReactNode } from "react";
import type { ArchiveDeleteScope } from "@/lib/session-sidebar/menu";
import type { SidebarProject } from "@/lib/session-tree/types";
import type { SidebarMenuItem } from "@/components/SidebarMenuSurface";
import { ChevronIcon, FileIcon, FolderIcon, RestoreIcon, TrashIcon } from "@/components/SidebarIcons";
import { deleteQuestionBody, type MenuContext } from "./menu-items";

export function archiveGroupMenuItems({ t, archive, bulk, menu }: MenuContext, project: SidebarProject): SidebarMenuItem[] {
  const ids = bulk.archiveDeleteIds({ projectKey: project.key });
  return [
    {
      type: "item",
      id: "restore-all",
      label: t("sidebar.restoreAllArchived", { count: ids.length }),
      icon: <RestoreIcon />,
      disabled: ids.length === 0,
      onSelect: () => archive.restoreFamilies(bulk.familiesOf(ids)),
    },
    { type: "separator", id: "separator-delete" },
    {
      type: "item",
      id: "delete-all",
      label: t("sidebar.deleteAllArchived", { count: ids.length }),
      icon: <TrashIcon />,
      danger: true,
      disabled: ids.length === 0,
      onSelect: ({ keepOpen }) => {
        keepOpen();
        menu.askArchiveDelete("all");
      },
    },
  ];
}

export function archiveMenuItems({ t, tree, folds, archive, bulk, menu }: MenuContext): SidebarMenuItem[] {
  const { archiveGroups } = tree;
  const all = bulk.archiveDeleteIds("all");
  const old = bulk.archiveDeleteIds("old");
  const folded = archiveGroups.filter((row) => !row.expanded).length;
  return [
    {
      type: "item",
      id: "collapse-all",
      label: t("sidebar.collapseAllGroups"),
      icon: <ChevronIcon />,
      disabled: folded === archiveGroups.length,
      onSelect: () => folds.setAllArchiveGroupsExpanded(false),
    },
    {
      type: "item",
      id: "expand-all",
      label: t("sidebar.expandAllGroups"),
      icon: <ChevronIcon className="sidebar-icon-down" />,
      disabled: folded === 0,
      onSelect: () => folds.setAllArchiveGroupsExpanded(true),
    },
    { type: "separator", id: "separator-sessions" },
    {
      type: "item",
      id: "restore-all",
      label: t("sidebar.restoreAllArchived", { count: all.length }),
      icon: <RestoreIcon />,
      disabled: all.length === 0,
      onSelect: () => archive.restoreFamilies(bulk.familiesOf(all)),
    },
    {
      type: "item",
      id: "delete-old",
      label: t("sidebar.deleteOldArchived", { count: old.length }),
      icon: <TrashIcon />,
      danger: true,
      disabled: old.length === 0,
      onSelect: ({ keepOpen }) => {
        keepOpen();
        menu.askArchiveDelete("old");
      },
    },
    {
      type: "item",
      id: "delete-all",
      label: t("sidebar.deleteAllArchived", { count: all.length }),
      icon: <TrashIcon />,
      danger: true,
      disabled: all.length === 0,
      onSelect: ({ keepOpen }) => {
        keepOpen();
        menu.askArchiveDelete("all");
      },
    },
  ];
}

export function archiveDeleteBody(ctx: MenuContext, scope: ArchiveDeleteScope | { projectKey: string }, project: SidebarProject | null): ReactNode {
  const { t, bulk, menu } = ctx;
  return deleteQuestionBody(ctx, {
    heading: project
      ? t("sidebar.deleteArchivedInProjectHeading", { name: project.name })
      : t(scope === "old" ? "sidebar.deleteOldArchivedHeading" : "sidebar.deleteAllArchivedHeading"),
    headingTitle: project?.root,
    notes: [t("sidebar.deleteArchivedMessage")],
    count: bulk.archiveDeleteIds(scope).length,
    onConfirm: () => bulk.deleteArchived(scope),
    onCancel: () => menu.askArchiveDelete(undefined),
  });
}

/** The Upload key's: files or a folder, picked from the menu's click, so the browser still opens its file dialog. */
export function uploadMenuItems({ t, pickUpload }: MenuContext): SidebarMenuItem[] {
  return [
    { type: "item", id: "upload-files", label: t("sidebar.uploadFiles"), icon: <FileIcon />, onSelect: () => pickUpload("files") },
    { type: "item", id: "upload-folder", label: t("sidebar.uploadFolder"), icon: <FolderIcon />, onSelect: () => pickUpload("folder") },
  ];
}
