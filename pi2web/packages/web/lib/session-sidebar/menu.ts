// The session sidebar's one popup menu: what it is open for, and the ages
// its archive and delete entries count by.
import type { SidebarProject } from "@/lib/session-tree/types";
import type { SidebarMenuAnchor } from "@/lib/session-sidebar/sidebar-menu-placement";
import type { SessionRow } from "./types";

/**
 * The one popup menu of the sidebar; kept above the virtualized rows.
 * `askDelete`: a menu turned into its delete question (a group's "Delete all
 * sessions", an archive header's "Delete all", the archive bar's two).
 */
export type SidebarMenuState =
  | { kind: "row"; row: SessionRow; anchor: SidebarMenuAnchor; opener: HTMLElement | null }
  | { kind: "group"; project: SidebarProject; olderCount: number; anchor: SidebarMenuAnchor; opener: HTMLElement; askDelete?: boolean }
  | { kind: "archive-group"; project: SidebarProject; anchor: SidebarMenuAnchor; opener: HTMLElement; askDelete?: boolean }
  | { kind: "archive"; anchor: SidebarMenuAnchor; opener: HTMLElement; askDelete?: ArchiveDeleteScope }
  /** The files' Upload key: files, or a folder with its subfolders. */
  | { kind: "upload"; anchor: SidebarMenuAnchor; opener: HTMLElement };

/** The archive bar's deletes: every archived session, or those archived over 30 days ago. */
export type ArchiveDeleteScope = "all" | "old";

/** "Archive sessions older than 7 days" in a project's menu. */
export const ARCHIVE_OLDER_THAN_MS = 7 * 24 * 60 * 60 * 1000;
/** The archive bar's "Delete archived over 30 days ago", by archive time. */
export const ARCHIVED_DELETE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** The tree row (and the button in it) that the open menu belongs to. */
export function activeMenuRowKey(menu: SidebarMenuState | null): string | null {
  return menu?.kind === "row"
    ? menu.row.key
    : menu?.kind === "group" ? `group:${menu.project.key}`
    : menu?.kind === "archive-group" ? `archive:${menu.project.key}` : null;
}
