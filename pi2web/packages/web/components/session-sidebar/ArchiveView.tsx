import type { RefObject } from "react";
import type { SidebarPanels } from "@/hooks/session-sidebar/useSidebarPanels";
import { useI18n } from "@/hooks/useI18n";
import type { SessionTreeReveal, SidebarRow } from "@/lib/session-tree/types";
import { SessionTree } from "@/components/SessionTree";
import { ChevronIcon, MoreIcon } from "@/components/SidebarIcons";
import type { TreeProps } from "./SessionsPanel";

interface Props {
  panels: SidebarPanels;
  archiveBackRef: RefObject<HTMLButtonElement | null>;
  archivedCount: number;
  /** The archive bar's ⋯ menu is open. */
  menuOpen: boolean;
  /** No archived project: the bar's menu has nothing to act on. */
  menuDisabled: boolean;
  onOpenMenu: (opener: HTMLElement) => void;
  treeProps: TreeProps;
  rows: SidebarRow[];
  reveal: SessionTreeReveal | null;
  onRevealHandled: (id: number) => void;
}

/**
 * The archive view, over the tree: mounted while open and on its way out,
 * inert then, so nothing in it is clicked twice; the tree is back under it
 * at once.
 */
export function ArchiveView({ panels, archiveBackRef, archivedCount, menuOpen, menuDisabled, onOpenMenu, treeProps, rows, reveal, onRevealHandled }: Props) {
  const { t } = useI18n();
  const { archiveMotion, endArchiveMotion, setArchiveView } = panels;
  return (
    <div
      className={`sidebar-sessions-view sidebar-archive-view${archiveMotion.archiveClass ? ` ${archiveMotion.archiveClass}` : ""}`}
      inert={archiveMotion.archiveInert}
      onAnimationEnd={(event) => { if (event.target === event.currentTarget) endArchiveMotion(); }}
    >
      <div className="sidebar-archive-bar">
        <button
          ref={archiveBackRef}
          type="button"
          className="sidebar-archive-back"
          title={t("sidebar.backToSessions")}
          aria-label={`${t("sidebar.backToSessions")}: ${t("sidebar.archivedCount", { count: archivedCount })}`}
          onClick={() => setArchiveView(false)}
        >
          <ChevronIcon size={13} className="sidebar-icon-back" />
          <span>{t("sidebar.archived")}</span>
          <span className="sidebar-archive-count">· {archivedCount}</span>
        </button>
        <button
          type="button"
          className={`sidebar-archive-menu-button${menuOpen ? " is-active" : ""}`}
          title={t("sidebar.archiveActions")}
          aria-label={t("sidebar.archiveActions")}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          disabled={menuDisabled}
          onClick={(event) => onOpenMenu(event.currentTarget)}
        >
          <MoreIcon size={13} />
        </button>
      </div>
      <SessionTree
        {...treeProps}
        rows={rows}
        emptyLabel={t("sidebar.noArchived")}
        reveal={reveal}
        onRevealHandled={onRevealHandled}
      />
    </div>
  );
}
