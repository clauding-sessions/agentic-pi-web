import type { CSSProperties, Ref } from "react";
import type { SessionInfo } from "@/lib/types";
import type { SessionFamily } from "@/lib/sessions/session-family";
import type { NewSessionContext, NewSessionOptions } from "@/lib/sessions/new-session-context";
import type { SelectSessionOptions, SessionSidebarControl } from "@/lib/session-sidebar/control";
import type { SessionRowHandlers } from "@/lib/session-sidebar/row-actions";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile, useTouchRows } from "@/hooks/useIsMobile";
import { useArchiveActions } from "@/hooks/session-sidebar/useArchiveActions";
import { useBulkDelete } from "@/hooks/session-sidebar/useBulkDelete";
import { useFileKeys } from "@/hooks/session-sidebar/useFileKeys";
import { useFileManager } from "@/hooks/session-sidebar/useFileManager";
import { useFilesSectionHeight } from "@/hooks/session-sidebar/useFilesSectionHeight";
import { useFocusAfterCommit } from "@/hooks/session-sidebar/useFocusAfterCommit";
import { useFolderPicker } from "@/hooks/session-sidebar/useFolderPicker";
import { useForkFamily } from "@/hooks/session-sidebar/useForkFamily";
import { useNewSessionContext } from "@/hooks/session-sidebar/useNewSessionContext";
import { useProjectActions } from "@/hooks/session-sidebar/useProjectActions";
import { useRowEditing } from "@/hooks/session-sidebar/useRowEditing";
import { useSessionList } from "@/hooks/session-sidebar/useSessionList";
import { useSessionOpening } from "@/hooks/session-sidebar/useSessionOpening";
import { useSessionReads } from "@/hooks/session-sidebar/useSessionReads";
import { useSidebarCwd } from "@/hooks/session-sidebar/useSidebarCwd";
import { useSidebarFocus } from "@/hooks/session-sidebar/useSidebarFocus";
import { useSidebarMenu } from "@/hooks/session-sidebar/useSidebarMenu";
import { useSidebarPanels } from "@/hooks/session-sidebar/useSidebarPanels";
import { useSidebarPrefs } from "@/hooks/session-sidebar/useSidebarPrefs";
import { useSidebarSearch } from "@/hooks/session-sidebar/useSidebarSearch";
import { useSidebarToasts } from "@/hooks/session-sidebar/useSidebarToasts";
import { useSidebarTree } from "@/hooks/session-sidebar/useSidebarTree";
import { useSidebarUiState } from "@/hooks/session-sidebar/useSidebarUiState";
import { useTreeFolds } from "@/hooks/session-sidebar/useTreeFolds";
import { useTreeReveal } from "@/hooks/session-sidebar/useTreeReveal";
import { useUnreadMarks } from "@/hooks/session-sidebar/useUnreadMarks";
import { DirectoryPicker } from "./DirectoryPicker";
import { SidebarToast } from "./SidebarToast";
import { ArchiveView } from "./session-sidebar/ArchiveView";
import { FilesPanel } from "./session-sidebar/FilesPanel";
import { FilesProjectPicker } from "./session-sidebar/FilesProjectPicker";
import { SessionsPanel, type TreeProps } from "./session-sidebar/SessionsPanel";
import { SidebarHeader } from "./session-sidebar/SidebarHeader";
import { SidebarMenus } from "./session-sidebar/SidebarMenus";

declare global {
  interface Window {
    piDesktop?: {
      selectDirectory: () => Promise<string | null>;
    };
  }
}

interface Props {
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => void;
  /** The row menu's "Insert into chat": the session joins the open composer as a chip. */
  onInsertSessionReference?: (session: SessionInfo) => void;
  /** A side chat's search hit: its parent opens, then the side chat's tab. */
  onSelectSideChat: (session: SessionInfo) => void;
  /** projectKey: the target's project identity when it is known (a group's "+", the composer's bar). */
  onNewSession?: (sessionId: string, cwd: string, projectKey?: string | null, options?: NewSessionOptions) => void;
  /** What the bar above a fresh composer moves through (`SessionSidebarControl`). */
  controlRef?: Ref<SessionSidebarControl>;
  /** The sidebar's cwd as the bar above a fresh composer shows it; reported when that changes. */
  onNewSessionContextChange?: (context: NewSessionContext | null) => void;
  initialSessionId?: string | null;
  /** `initialSessionId` is the URL's `?session=`: a toast says so when it is gone. */
  initialSessionLinked?: boolean;
  skipInitialProjectSelection?: boolean;
  onInitialRestoreDone?: () => void;
  refreshKey?: number;
  onSessionDeleted?: (sessionId: string) => void;
  selectedCwd?: string | null;
  onCwdChange?: (
    cwd: string | null,
    projectRoot?: string | null,
    projectKey?: string | null,
  ) => void;
  onOpenFile?: (filePath: string, fileName: string, options?: { sourceSessionId?: string | null; modeHint?: "diff" }) => void;
  /** The explorer moved or renamed an entry (lexical paths, as tabs hold them). */
  onFileEntryMoved?: (from: string, to: string) => void;
  onFileEntryDeleted?: (path: string) => void;
  explorerRefreshKey?: number;
  onExplorerRefresh?: () => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (entries: Array<{ path: string; isDir: boolean }>) => void;
  /** Fired when sessions that are not currently selected finish running.
   *  Lets the app play a cross-workspace completion tone. `since`: no earlier
   *  than the poll that last saw them running (a chime claim's bound, #1688). */
  onBackgroundTaskDone?: (sessionIds: string[], since: number) => void;
  /**
   * Sessions that finished while the tab was hidden (#1484): usually the
   * selected one, which `unreadSessionIds` excludes. Counted by the favicon
   * until the tab is opened again; never persisted, never dotted.
   */
  hiddenFinishedSessionIds?: Set<string>;
  onRunningSessionIdsChange?: (ids: Set<string>) => void;
  onSessionsChange?: (sessions: SessionInfo[]) => void;
}

export function SessionSidebar({ selectedSessionId, onSelectSession, onSelectSideChat, onNewSession, controlRef, onNewSessionContextChange, initialSessionId, initialSessionLinked, skipInitialProjectSelection, onInitialRestoreDone, refreshKey, onSessionDeleted, selectedCwd: selectedCwdProp, onCwdChange, onOpenFile, onFileEntryMoved, onFileEntryDeleted, explorerRefreshKey, onExplorerRefresh, onAtMention, onAtMentions, onInsertSessionReference, onBackgroundTaskDone, hiddenFinishedSessionIds, onRunningSessionIdsChange, onSessionsChange }: Props) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  // The session list's touch layout (tall rows, ⋯ always shown) follows a
  // finger, not only a phone's width: the CSS row sizes' switch.
  const touchRows = useTouchRows();
  const focusAfterCommit = useFocusAfterCommit();
  const toasts = useSidebarToasts();
  const { toast, showToast, dismissToast } = toasts;
  const { uiState, uiStateLoaded, uiStateSynced, applyUiStateRequest, applyUiState, snapshotUiState, noteUiRevision } = useSidebarUiState(showToast);
  const unread = useUnreadMarks(uiState.readAt);
  const list = useSessionList({ refreshKey, setUnreadMarks: unread.setUnreadMarks, noteUiRevision, onRunningSessionIdsChange, onSessionsChange });
  const { markFamilyRead, restoreUnread } = useSessionReads({ selectedSessionId, readAt: uiState.readAt, applyUiStateRequest, unread, list, onBackgroundTaskDone, hiddenFinishedSessionIds });
  const prefs = useSidebarPrefs();
  const panels = useSidebarPanels(isMobile, prefs);
  const { stacked, sidebarTab, filesCollapsed, filesFold, archiveView, archiveMotion } = panels;
  const focus = useSidebarFocus(panels);
  const { headerRef, setSidebarRoot, filesSizer } = useFilesSectionHeight(stacked);
  const search = useSidebarSearch();
  const fileManager = useFileManager();
  const sidebarCwd = useSidebarCwd({
    allSessions: list.allSessions,
    refreshKey,
    selectedCwdProp,
    onCwdChange,
    initialSessionId,
    initialSessionLinked,
    skipInitialProjectSelection,
    onSelectSession,
    onInitialRestoreDone,
    showToast,
  });
  const { selectedCwd, setSelectedCwd, setValidatedProject } = sidebarCwd;
  const folderPicker = useFolderPicker({ setSelectedCwd, setValidatedProject, focusAfterCommit });
  const tree = useSidebarTree({
    list,
    uiState,
    uiStateSynced,
    applyUiStateRequest,
    unreadSessionIds: unread.unreadSessionIds,
    selectedSessionId,
    selectedProject: sidebarCwd.selectedProject,
    prefs,
    archiveMounted: archiveMotion.archiveMounted,
  });
  const reveal = useTreeReveal({
    selectedSessionId,
    list,
    uiState,
    uiStateLoaded,
    prefs,
    tree,
    stacked,
    sidebarTab,
    archiveView,
    sessionSearchOpen: search.sessionSearchOpen,
    sessionSearchQuery: search.sessionSearchQuery,
  });
  const folds = useTreeFolds(prefs, tree, panels, reveal.revealSelectedAgain);
  const editing = useRowEditing({ loadSessions: list.loadSessions, onSessionDeleted, applyUiState, focusAfterCommit, focus });
  const menu = useSidebarMenu({
    renamingRootId: editing.renamingRootId,
    confirmDeleteRootId: editing.confirmDeleteRootId,
    loadSessions: list.loadSessions,
    treeSelectionInput: tree.treeSelectionInput,
    visibleRows: archiveView ? tree.archiveRows : tree.model.rows,
  });
  const { closeMenu } = menu;
  const archive = useArchiveActions({
    applyUiState,
    snapshotUiState,
    unread,
    restoreUnread,
    runningSessionIds: list.runningSessionIds,
    prefs,
    panels,
    focus,
    closeMenu,
    setSessionSearchOpen: search.setSessionSearchOpen,
    revealArchiveProject: reveal.revealArchiveProject,
    showToast,
    focusAfterCommit,
  });
  const bulk = useBulkDelete({ tree, focus, archiveFamilies: archive.archiveFamilies, closeMenu, loadSessions: list.loadSessions, onSessionDeleted, showToast, focusAfterCommit });
  const opening = useSessionOpening({ controlRef, selectedSessionId, onSelectSession, onSelectSideChat, onNewSession, list, sidebarCwd, folderPicker, closeMenu });
  const forkFamily = useForkFamily({
    selectedSessionId,
    list,
    setUnreadMarks: unread.setUnreadMarks,
    panels,
    focus,
    openRevealFocusRef: reveal.openRevealFocusRef,
    handleSelectSessionFromList: opening.handleSelectSessionFromList,
    showToast,
  });
  const newSessionContext = useNewSessionContext(sidebarCwd, tree.projectChoiceList, tree.projectNames, onNewSessionContextChange);
  const projectActions = useProjectActions({ tree, sidebarCwd, focus, applyUiState, revealGroup: reveal.revealGroup, fileManager, showToast, focusAfterCommit });
  const explorerCwd = selectedCwd ?? selectedCwdProp ?? null;
  const fileKeys = useFileKeys({ explorerCwd, explorerRefreshKey, onExplorerRefresh, prefs, panels, focus, setFileSearchOpen: search.setFileSearchOpen });
  const changedFilesTitle = explorerCwd && fileKeys.changesCount > 0 ? t("sidebar.changedFiles", { count: fileKeys.changesCount }) : undefined;

  const rowHandlers: SessionRowHandlers = {
    insertIntoChat: onInsertSessionReference,
    setPinned: archive.setFamilyPinned,
    startRename: editing.startRename,
    fork: forkFamily,
    markRead: markFamilyRead,
    archive: archive.archiveFamily,
    restore: archive.restoreFamily,
    requestDelete: editing.requestDelete,
  };

  const treeProps: TreeProps = {
    layout: touchRows ? "mobile" : "desktop",
    // Until pins and archive have loaded, archived rows would flash in.
    loading: list.loading || !uiStateLoaded,
    error: list.error,
    renamingRootId: editing.renamingRootId,
    renamingProjectKey: editing.renamingProjectKey,
    confirmDeleteRootId: editing.confirmDeleteRootId,
    activeMenuRowKey: menu.activeMenuRowKey,
    onSelectFamily: opening.handleSelectFamily,
    onToggleGroup: folds.handleToggleGroup,
    onShowMore: folds.handleShowMore,
    onShowLess: folds.handleShowLess,
    onTogglePinned: folds.handleTogglePinned,
    onToggleRecentSection: folds.handleToggleRecentSection,
    onToggleWorkflowRuns: prefs.toggleWorkflowRuns, // [agentic-fork]
    onToggleDevice: prefs.toggleDevice,
    onArchiveFamily: archive.archiveFamily,
    onRestoreFamily: archive.restoreFamily,
    onOpenRowMenu: menu.openRowMenu,
    onRowContextMenu: menu.handleContextMenu,
    onRenameCommit: (family: SessionFamily, value: string) => { void editing.commitRename(family, value); },
    onRenameCancel: editing.cancelRename,
    onRenameProjectCommit: editing.commitProjectRename,
    onRenameProjectCancel: editing.cancelProjectRename,
    onDeleteConfirm: (family: SessionFamily) => { void editing.performDelete(family); },
    onDeleteCancel: editing.cancelDelete,
    onGroupNew: opening.handleGroupNew,
    onGroupMenu: menu.handleGroupMenu,
    onPinEmptyGroup: projectActions.pinEmptyGroup,
    onToggleArchiveGroup: folds.handleToggleArchiveGroup,
    onArchiveGroupMenu: menu.handleArchiveGroupMenu,
    onOpenOtherProject: projectActions.openOtherProject,
    onOpenArchive: () => archive.openArchiveView(),
    // The archive view has no group rows: only the main tree's can be dragged.
    onMoveGroup: projectActions.moveProject,
  };

  return (
    <div
      ref={setSidebarRoot}
      className={`session-sidebar${stacked ? " is-files-below" : ""}${stacked && filesCollapsed ? " is-files-collapsed" : ""}${stacked && filesFold.moving ? " is-files-folding" : ""}${toast ? " has-toast" : ""}`}
      style={{ "--sidebar-files-height": `${filesSizer.width}px` } as CSSProperties}
      onFocus={focus.onRootFocus}
      onBlur={focus.onRootBlur}
    >
      {folderPicker.open && (
        <DirectoryPicker
          initialPath={folderPicker.value}
          busy={folderPicker.validating}
          error={folderPicker.error}
          onCancel={folderPicker.cancel}
          onSelect={(path) => void folderPicker.commitCustomPath(path)}
        />
      )}
      <SidebarHeader
        headerRef={headerRef}
        searchButtonRef={focus.searchButtonRef}
        panels={panels}
        search={search}
        listMode={prefs.listMode}
        onToggleListMode={folds.handleToggleListMode}
        selectedCwd={selectedCwd}
        onNewSession={opening.handleNewSession}
        explorerCwd={explorerCwd}
        changesCount={fileKeys.changesCount}
        changedFilesTitle={changedFilesTitle}
      />

      <SessionsPanel
        panels={panels}
        search={search}
        selectedSessionId={selectedSessionId}
        onSelectSession={opening.handleSelectSessionFromList}
        onSelectSideChat={onSelectSideChat}
        sessions={list.allSessions}
        archivedSessionIds={tree.archiveIndex.ids}
        projectNames={tree.projectNames}
        treeProps={treeProps}
        rows={tree.model.rows}
        reveal={reveal.treeReveal}
        onRevealHandled={reveal.handleRevealHandled}
        archive={(
          <ArchiveView
            panels={panels}
            archiveBackRef={focus.archiveBackRef}
            archivedCount={tree.model.archivedCount}
            menuOpen={menu.menu?.kind === "archive"}
            menuDisabled={tree.archiveGroups.length === 0}
            onOpenMenu={menu.openArchiveMenu}
            treeProps={treeProps}
            rows={tree.archiveRows}
            reveal={reveal.archiveReveal}
            onRevealHandled={reveal.handleArchiveRevealHandled}
          />
        )}
      />

      {/* Below the sessions, the separator: drag, arrows, Home/End, Enter
          or a double-click to reset (useResizablePanel). Only while the
          files section is open and still: a drag never meets the fold's
          height transition. */}
      {stacked && filesFold.open && (
        <div
          {...filesSizer.separatorProps}
          aria-controls="session-sidebar-panel-files"
          className={`panel-resize-handle sidebar-files-resize-handle${filesSizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="sidebar-files"
          title={`${t("sidebar.resizeFiles")}: ${t("sidebar.resizeFilesHint")}`}
        />
      )}

      <FilesPanel
        panels={panels}
        search={search}
        keys={fileKeys}
        toasts={toasts}
        fileManager={fileManager}
        isMobile={isMobile}
        explorerCwd={explorerCwd}
        changedFilesTitle={changedFilesTitle}
        uploadMenuOpen={menu.menu?.kind === "upload"}
        onToggleUploadMenu={menu.toggleUploadMenu}
        picker={(
          <FilesProjectPicker
            stacked={stacked}
            isMobile={isMobile}
            sidebarCwd={sidebarCwd}
            focus={focus}
            folderPicker={folderPicker}
            tree={tree}
            newSessionContext={newSessionContext}
            initialSessionId={initialSessionId}
            onPick={opening.handleFilesPick}
          />
        )}
        onOpenFile={onOpenFile}
        onFileEntryMoved={onFileEntryMoved}
        onFileEntryDeleted={onFileEntryDeleted}
        onAtMention={onAtMention}
        onAtMentions={onAtMentions}
      />

      <SidebarMenus
        isMobile={isMobile}
        menu={menu}
        tree={tree}
        folds={folds}
        editing={editing}
        projectActions={projectActions}
        fileManager={fileManager}
        archive={archive}
        bulk={bulk}
        rowHandlers={rowHandlers}
        pickUpload={fileKeys.pickUpload}
      />
      <SidebarToast toast={toast} onDismiss={dismissToast} dismissLabel={t("sidebar.dismiss")} />
    </div>
  );
}
