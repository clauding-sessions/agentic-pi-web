import type { ReactNode } from "react";
import type { SidebarPanels } from "@/hooks/session-sidebar/useSidebarPanels";
import type { SidebarSearch } from "@/hooks/session-sidebar/useSidebarSearch";
import { useI18n } from "@/hooks/useI18n";
import type { SelectSessionOptions } from "@/lib/session-sidebar/control";
import type { SessionTreeReveal, SidebarRow } from "@/lib/session-tree/types";
import type { SessionInfo } from "@/lib/types";
import { SessionSearch } from "@/components/SessionSearch";
import { SessionTree, type SessionTreeProps } from "@/components/SessionTree";

/** What both trees (the main one and the archive's) share. */
export type TreeProps = Omit<SessionTreeProps, "rows" | "emptyLabel" | "reveal" | "onRevealHandled">;

interface Props {
  panels: SidebarPanels;
  search: SidebarSearch;
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => void;
  onSelectSideChat: (session: SessionInfo) => void;
  sessions: SessionInfo[];
  archivedSessionIds: ReadonlySet<string>;
  projectNames: Readonly<Record<string, string>> | undefined;
  treeProps: TreeProps;
  rows: SidebarRow[];
  reveal: SessionTreeReveal | null;
  onRevealHandled: (id: number) => void;
  /** The archive view (ArchiveView), while it is mounted. */
  archive: ReactNode;
}

/**
 * Sessions: every project's sessions, or the archive. A tab's panel, or the
 * top section, always shown, filling what the files leave.
 */
export function SessionsPanel({ panels, search, selectedSessionId, onSelectSession, onSelectSideChat, sessions, archivedSessionIds, projectNames, treeProps, rows, reveal, onRevealHandled, archive }: Props) {
  const { t } = useI18n();
  const { stacked, sidebarTab, archiveMotion, sessionsPanelRef, rememberScroll } = panels;
  const { sessionSearchOpen, sessionSearchQuery, setSessionSearchQuery } = search;
  return (
    <div
      ref={sessionsPanelRef}
      id="session-sidebar-panel-sessions"
      role={stacked ? "region" : "tabpanel"}
      aria-label={stacked ? t("sidebar.tabSessions") : undefined}
      aria-labelledby={stacked ? undefined : "session-sidebar-tab-sessions"}
      hidden={!stacked && sidebarTab !== "sessions"}
      className="sidebar-panel sidebar-sessions-panel"
      onScrollCapture={rememberScroll}
    >
      {sessionSearchOpen && (
        <div className="sidebar-search">
          <input
            id="session-search-input"
            type="search"
            autoFocus
            value={sessionSearchQuery}
            maxLength={200}
            aria-label={t("sidebar.searchSessions")}
            placeholder={t("sidebar.searchSessions")}
            onChange={(event) => setSessionSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.stopPropagation();
                setSessionSearchQuery("");
              }
            }}
            className="sidebar-search-input"
          />
        </div>
      )}
      <SessionSearch
        open={sessionSearchOpen}
        query={sessionSearchQuery}
        selectedSessionId={selectedSessionId}
        onSelectSession={onSelectSession}
        onSelectSideChat={onSelectSideChat}
        sessions={sessions}
        archivedSessionIds={archivedSessionIds}
        projectNames={projectNames}
      >
        {/* The tree and the archive view share one cell: the archive
            slides in over the tree and away from it again. */}
        <div className="sidebar-sessions-views">
          {/* Kept mounted under the archive view, so going back finds it as
              it was: inert while the archive slides in, then hidden. */}
          <div className="sidebar-sessions-view" hidden={archiveMotion.mainHidden} inert={archiveMotion.mainInert}>
            <SessionTree
              {...treeProps}
              rows={rows}
              emptyLabel={t("sidebar.noSessions")}
              reveal={reveal}
              onRevealHandled={onRevealHandled}
            />
          </div>
          {archiveMotion.archiveMounted && archive}
        </div>
      </SessionSearch>
    </div>
  );
}
