import type { RefObject } from "react";
import { useHeaderFit } from "@/hooks/session-sidebar/useHeaderFit";
import type { SidebarPanels } from "@/hooks/session-sidebar/useSidebarPanels";
import type { SidebarSearch } from "@/hooks/session-sidebar/useSidebarSearch";
import { useI18n } from "@/hooks/useI18n";
import type { SidebarListMode } from "@/lib/session-tree/types";
import { Link } from "@/components/Link"; // [agentic-fork]
import { PiWebTitle } from "@/components/PiWebTitle";
import { ClockIcon, FolderIcon, MessageIcon, PlusIcon, SearchIcon } from "@/components/SidebarIcons";
import { WfIcon } from "@/components/workflows/icons"; // [agentic-fork]

interface Props {
  headerRef: RefObject<HTMLDivElement | null>;
  searchButtonRef: RefObject<HTMLButtonElement | null>;
  panels: SidebarPanels;
  search: SidebarSearch;
  listMode: SidebarListMode;
  onToggleListMode: () => void;
  /** The sidebar's cwd: where New starts a session. */
  selectedCwd: string | null;
  onNewSession: () => void;
  /** The folder the files show, and how many of its files are changed (the files tab's count). */
  explorerCwd: string | null;
  changesCount: number;
  changedFilesTitle: string | undefined;
}

/**
 * One toolbar row, in the cells of the chat's top bar beside it (its line
 * continues that bar's): Sessions | Files, then New and the search of the
 * tab in view, then Sort by date, always there. Only the two tabs are the
 * tablist. With the files below the sessions there is nothing to choose: the
 * brand stands there (the panel's anchor, the versions on a click), and the
 * search is the sessions'.
 */
export function SidebarHeader({ headerRef, searchButtonRef, panels, search, listMode, onToggleListMode, selectedCwd, onNewSession, explorerCwd, changesCount, changedFilesTitle }: Props) {
  const { t } = useI18n();
  const { stacked, sidebarTab, switchTab, handleTabKeyDown, archiveView, sessionsTabRef, filesTabRef } = panels;
  const { sessionSearchOpen, setSessionSearchOpen, fileSearchOpen, setFileSearchOpen } = search;
  // The toolbar row's search button searches the files on the files tab:
  // the head has no search of its own. Below the sessions it is the
  // sessions' search alone; the files section's header has the files'.
  const sessionsShown = stacked || sidebarTab === "sessions";
  const searchesFiles = !stacked && sidebarTab === "files" && explorerCwd !== null;
  // Sort by date is pressed while the recent list is in view: not on the
  // files tab, nor under the archive view.
  const listModePressed = listMode === "recent" && sessionsShown && !archiveView;
  // What the toolbar row's widths depend on: New's label, and the tabs (the
  // chosen tab's label is bolder, the files tab carries the count). The
  // brand's text reports its own changes (fitHeader).
  const fitHeader = useHeaderFit(headerRef, (stacked
    ? ["below", t("sidebar.new")]
    : ["tabs", t("sidebar.tabSessions"), t("sidebar.tabFiles"), t("sidebar.new"), explorerCwd && changesCount > 0 ? changesCount : "", sidebarTab]
  ).join("\n"));

  return (
    <div ref={headerRef} className="sidebar-header">
      {stacked && <PiWebTitle onWidthChange={fitHeader} />}
      {!stacked && (
        <div className="sidebar-tabs-list" role="tablist" aria-label={t("sidebar.tabsLabel")}>
          <button
            ref={sessionsTabRef}
            type="button"
            role="tab"
            id="session-sidebar-tab-sessions"
            aria-selected={sidebarTab === "sessions"}
            aria-controls="session-sidebar-panel-sessions"
            tabIndex={sidebarTab === "sessions" ? 0 : -1}
            className={`sidebar-tab${sidebarTab === "sessions" ? " is-selected" : ""}`}
            onClick={() => switchTab("sessions")}
            onKeyDown={handleTabKeyDown}
          >
            <MessageIcon size={13} className="sidebar-tab-icon" />
            <span className="sidebar-tab-label">{t("sidebar.tabSessions")}</span>
          </button>
          <button
            ref={filesTabRef}
            type="button"
            role="tab"
            id="session-sidebar-tab-files"
            aria-selected={sidebarTab === "files"}
            aria-controls="session-sidebar-panel-files"
            tabIndex={sidebarTab === "files" ? 0 : -1}
            title={changedFilesTitle}
            className={`sidebar-tab${sidebarTab === "files" ? " is-selected" : ""}`}
            onClick={() => switchTab("files")}
            onKeyDown={handleTabKeyDown}
          >
            <FolderIcon size={13} className="sidebar-tab-icon" />
            <span className="sidebar-tab-label">{t("sidebar.tabFiles")}</span>
            {explorerCwd && changesCount > 0 && <span className="sidebar-tab-count" aria-hidden="true">{changesCount}</span>}
          </button>
        </div>
      )}
      <span className="sidebar-header-spacer" />
      <button
        type="button"
        className="sidebar-new-button"
        onClick={onNewSession}
        disabled={!selectedCwd}
        title={selectedCwd ? t("sidebar.newSessionTitle", { path: selectedCwd }) : t("sidebar.selectProject")}
      >
        <PlusIcon size={12} />
        <span className="sidebar-new-label">{t("sidebar.new")}</span>
      </button>
      <button
        ref={searchButtonRef}
        type="button"
        onClick={() => {
          // The search of the tab in view: the files tab's searches its
          // files; without a folder there, it opens the sessions tab's.
          if (searchesFiles) {
            setFileSearchOpen((open) => !open);
            return;
          }
          if (!sessionsShown) {
            switchTab("sessions");
            setSessionSearchOpen(true);
            return;
          }
          setSessionSearchOpen((open) => !open);
        }}
        title={searchesFiles ? t("sidebar.searchFiles") : t("sidebar.toggleSessionSearch")}
        aria-label={searchesFiles ? t("sidebar.searchFiles") : t("sidebar.toggleSessionSearch")}
        aria-expanded={searchesFiles ? fileSearchOpen : sessionSearchOpen}
        aria-controls={searchesFiles ? "file-search-input" : "session-search-input"}
        className={`sidebar-search-toggle${(searchesFiles ? fileSearchOpen : sessionSearchOpen) ? " is-active" : ""}`}
      >
        <SearchIcon size={16} />
      </button>
      <button
        type="button"
        className={`sidebar-search-toggle sidebar-list-mode-toggle${listModePressed ? " is-active" : ""}`}
        aria-pressed={listModePressed}
        aria-label={t("sidebar.listRecent")}
        title={t("sidebar.listRecent")}
        onClick={onToggleListMode}
      >
        <ClockIcon size={15} />
      </button>
      {/* [agentic-fork] Entry to the workflow area (/workflows). */}
      <Link href="/workflows" className="sidebar-search-toggle" aria-label={t("workflows.sidebarEntry")} title={t("workflows.sidebarEntry")}>
        <WfIcon name="workflow" size={15} />
      </Link>
    </div>
  );
}
