import type { ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { sessionRowTitle } from "@/lib/session-tree/title";
import { SidebarMenu } from "@/components/SidebarMenu";
import type { SidebarMenuItem } from "@/components/SidebarMenuSurface";
import { archiveDeleteBody, archiveGroupMenuItems, archiveMenuItems, uploadMenuItems } from "./archive-menu-items";
import { groupMenuItems, projectDeleteBody, sessionMenuItems, type MenuContext } from "./menu-items";

type Props = Omit<MenuContext, "t">;

/**
 * The one popup menu of the sidebar, above the virtualized rows: one
 * instance whatever it is for (a row, a group, the archive, Upload), its
 * entries, title and width from what opened it.
 */
export function SidebarMenus(props: Props) {
  const { t } = useI18n();
  const ctx: MenuContext = { ...props, t };
  const { menu: { menu, menuRow, closeMenu }, tree: { projectByKey, archiveGroups }, isMobile } = props;

  let menuTitle: string | undefined;
  let menuLabel = "";
  // Room for "Archive sessions older than 7 days · N".
  let menuWidth: number | undefined;
  let menuItems: SidebarMenuItem[] | undefined;
  let menuBody: ReactNode = null;
  if (menu?.kind === "row" && menuRow) {
    menuTitle = sessionRowTitle(menuRow.family.root);
    menuLabel = t("sidebar.sessionActions");
    menuItems = sessionMenuItems(ctx, menuRow);
  } else if (menu?.kind === "group") {
    // The project as the tree has it now: pinned, unpinned, renamed or moved in another window while the menu is open.
    const project = projectByKey.get(menu.project.key) ?? menu.project;
    menuTitle = project.name;
    menuLabel = t("sidebar.projectActions", { name: project.name });
    menuItems = groupMenuItems(ctx, project, menu.olderCount);
    if (menu.askDelete) menuBody = projectDeleteBody(ctx, project);
    menuWidth = 264;
  } else if (menu?.kind === "archive-group") {
    const project = archiveGroups.find((row) => row.project.key === menu.project.key)?.project ?? menu.project;
    menuTitle = project.name;
    menuLabel = t("sidebar.archivedProjectActions", { name: project.name });
    menuItems = archiveGroupMenuItems(ctx, project);
    if (menu.askDelete) menuBody = archiveDeleteBody(ctx, { projectKey: project.key }, project);
    menuWidth = 248;
  } else if (menu?.kind === "upload") {
    menuLabel = t("sidebar.uploadFilesTitle");
    menuItems = uploadMenuItems(ctx);
  } else if (menu?.kind === "archive") {
    menuTitle = t("sidebar.archived");
    menuLabel = t("sidebar.archiveActions");
    menuItems = archiveMenuItems(ctx);
    if (menu.askDelete) menuBody = archiveDeleteBody(ctx, menu.askDelete, null);
    menuWidth = 280;
  }

  return (
    <SidebarMenu
      open={menu !== null}
      anchor={menu?.anchor ?? null}
      sheet={isMobile}
      ariaLabel={menuLabel}
      title={menuTitle}
      items={menuItems}
      cancelLabel={t("sidebar.cancel")}
      focusCancel={menuBody !== null}
      onClose={closeMenu}
      returnFocusTo={menu?.opener ?? null}
      width={menuWidth}
    >
      {menuBody}
    </SidebarMenu>
  );
}
