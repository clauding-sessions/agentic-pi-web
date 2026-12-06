import { useRef, type ReactNode } from "react";
import type { FileKeys as FileKeysState } from "@/hooks/session-sidebar/useFileKeys";
import type { FileManager } from "@/hooks/session-sidebar/useFileManager";
import type { SidebarPanels } from "@/hooks/session-sidebar/useSidebarPanels";
import type { SidebarSearch } from "@/hooks/session-sidebar/useSidebarSearch";
import type { SidebarToasts } from "@/hooks/session-sidebar/useSidebarToasts";
import { useI18n } from "@/hooks/useI18n";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import { FileExplorer } from "@/components/FileExplorer";
import { ChevronIcon, SearchIcon } from "@/components/SidebarIcons";
import { SidebarToast } from "@/components/SidebarToast";
import { FileKeys } from "./FileKeys";
import { ToolbarIconButton } from "./ToolbarIconButton";

interface Props {
  panels: SidebarPanels;
  search: SidebarSearch;
  keys: FileKeysState;
  toasts: SidebarToasts;
  fileManager: FileManager;
  isMobile: boolean;
  explorerCwd: string | null;
  changedFilesTitle: string | undefined;
  uploadMenuOpen: boolean;
  onToggleUploadMenu: (opener: HTMLElement) => void;
  /** The project and worktree picker (FilesProjectPicker). */
  picker: ReactNode;
  onOpenFile?: (filePath: string, fileName: string, options?: { sourceSessionId?: string | null; modeHint?: "diff" }) => void;
  onFileEntryMoved?: (from: string, to: string) => void;
  onFileEntryDeleted?: (path: string) => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (entries: Array<{ path: string; isDir: boolean }>) => void;
}

/**
 * Files: the project and worktree in use, and its files. A tab's panel, or
 * the section below the sessions, under a header row of its own that folds
 * it (only that row then shows, at the bottom).
 */
export function FilesPanel({ panels, search, keys, toasts, fileManager, isMobile, explorerCwd, changedFilesTitle, uploadMenuOpen, onToggleUploadMenu, picker, onOpenFile, onFileEntryMoved, onFileEntryDeleted, onAtMention, onAtMentions }: Props) {
  const { t } = useI18n();
  const { stacked, sidebarTab, filesCollapsed, setFilesSectionCollapsed, filesFold, endFilesFold, filesPanelRef, rememberScroll } = panels;
  const { fileSearchOpen, setFileSearchOpen } = search;
  // The explorer's scroll container is always mounted (empty without a cwd),
  // so the scrollbar hook stays bound to the element that is on the page.
  const explorerScrollRef = useRef<HTMLDivElement>(null);
  useScrollbarVisibility(explorerScrollRef);
  const fileKeys = (ignoredFilesClassName?: string) => (
    <FileKeys
      keys={keys}
      explorerCwd={explorerCwd}
      stacked={stacked}
      uploadMenuOpen={uploadMenuOpen}
      onToggleUploadMenu={onToggleUploadMenu}
      ignoredFilesClassName={ignoredFilesClassName}
    />
  );

  return (
    <div
      ref={filesPanelRef}
      id="session-sidebar-panel-files"
      role={stacked ? "region" : "tabpanel"}
      aria-label={stacked ? t("sidebar.tabFiles") : undefined}
      aria-labelledby={stacked ? undefined : "session-sidebar-tab-files"}
      hidden={!stacked && sidebarTab !== "files"}
      className="sidebar-panel sidebar-files-panel"
      onScrollCapture={rememberScroll}
      onTransitionEnd={(event) => { if (event.target === event.currentTarget && event.propertyName === "height") endFilesFold(); }}
    >
      {/* Below the sessions, one row: the section's toggle (its label,
          then the count, give way first), then the files' keys at its
          right end, in the files tab's order with the search last. They
          stay in this row while the section is folded. */}
      {stacked && (
        <div className="sidebar-files-section">
          <button
            type="button"
            className="sidebar-files-section-toggle"
            aria-expanded={!filesCollapsed}
            aria-controls="session-sidebar-files-body"
            title={changedFilesTitle}
            onClick={() => setFilesSectionCollapsed(!filesCollapsed)}
          >
            <ChevronIcon size={12} strokeWidth={3} className={`session-tree-chevron${filesCollapsed ? "" : " is-open"}`} />
            <span className="sidebar-files-section-label">{t("sidebar.tabFiles")}</span>
            {/* As the pinned section's count; the changes key says it to a screen reader. */}
            {changedFilesTitle && <span className="sidebar-files-section-count" aria-hidden="true">· {keys.changesCount}</span>}
          </button>
          <div className="sidebar-files-keys" role="group" aria-label={t("sidebar.fileActions")}>
            {fileKeys()}
            <ToolbarIconButton
              onClick={keys.toggleFileSearch}
              disabled={!explorerCwd}
              title={t("sidebar.searchFiles")}
              expanded={fileSearchOpen}
              controls="file-search-input"
            >
              <SearchIcon size={13} />
            </ToolbarIconButton>
          </div>
        </div>
      )}
      {/* Everything under that header row: hidden while the section is
          folded, never unmounted. Shown from the start of an unfold, and
          until the end of a fold, inert then. */}
      <div id="session-sidebar-files-body" className="sidebar-files-body" hidden={stacked && filesFold.bodyHidden} inert={stacked && filesFold.bodyInert}>
        {/* One head: the folder in use, then (in the files tab) what is
            done with it; below the sessions the keys are the header row's.
            The buttons are the head's, not the picker's: its group names
            only the project and worktree. */}
        <div className="sidebar-files-head">
          {picker}
          {/* The files tab's keys, under the picker. Always the same
              buttons in the same places: the changes view stays (disabled)
              while there is nothing changed, so nothing moves as an agent
              edits files and commits. The folder's actions first, the
              tree's two views last (what it lists, then its changes); its
              search is the toolbar row's search button. */}
          {!stacked && explorerCwd && (
            <div className="sidebar-files-actions" role="group" aria-label={t("sidebar.fileActions")}>
              {fileKeys("sidebar-files-views-start")}
            </div>
          )}
        </div>

        {/* Mounted whenever there is a cwd, also while the tab or the folded
            section hides it, so the expanded tree, a search and an upload in
            progress survive a switch. */}
        <div ref={explorerScrollRef} className="sidebar-files-scroll scrollbar-subtle">
          {explorerCwd && (
            <FileExplorer
              ref={keys.fileExplorerRef}
              cwd={explorerCwd}
              onOpenFile={onOpenFile ?? (() => {})}
              onToast={toasts.showFileToast}
              fileManager={fileManager.reveal}
              mobile={isMobile}
              onEntryMoved={onFileEntryMoved}
              onEntryDeleted={onFileEntryDeleted}
              refreshKey={keys.explorerKey}
              onAtMention={onAtMention}
              onAtMentions={onAtMentions}
              onUploadBusyChange={keys.setUploadBusy}
              changesCollapsed={keys.changesCollapsed}
              onChangesCountChange={keys.setChangesCount}
              fileSearchOpen={fileSearchOpen}
              onFileSearchOpenChange={setFileSearchOpen}
              showHidden={keys.showIgnoredFiles}
            />
          )}
        </div>
      </div>
      <SidebarToast
        toast={toasts.fileToast}
        onDismiss={toasts.dismissFileToast}
        dismissLabel={t("sidebar.dismiss")}
        regionClassName="sidebar-files-toast-region"
      />
    </div>
  );
}
