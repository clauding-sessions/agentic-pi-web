// The sidebar's file explorer: the project's files as a tree, what Git reports changed above it,
// a search, and the entries' create / rename / move / delete, uploads and drops. The hooks in
// hooks/file-explorer/ keep its state; the views in components/file-explorer/ draw it.
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";
import { useChangesView } from "@/hooks/file-explorer/useChangesView";
import { useDropZone, useExplorerDrop } from "@/hooks/file-explorer/useExplorerDrop";
import { FileManageContext, useFileManage } from "@/hooks/file-explorer/useFileManage";
import { useFileSearch } from "@/hooks/file-explorer/useFileSearch";
import { useFileTree } from "@/hooks/file-explorer/useFileTree";
import { useFileUpload } from "@/hooks/file-explorer/useFileUpload";
import { useGitChanges } from "@/hooks/file-explorer/useGitChanges";
import { useI18n } from "@/hooks/useI18n";
import type { FileExplorerToast, OpenFileHandler } from "@/lib/file-explorer";
import { ChangesSection } from "./file-explorer/ChangesSection";
import { DropHint } from "./file-explorer/DropHint";
import { FileRowMenu } from "./file-explorer/FileRowMenu";
import { FileSearchPanel } from "./file-explorer/FileSearchPanel";
import { NewFolderRow } from "./file-explorer/InlineNameInput";
import { TreeNode, type TreeView } from "./file-explorer/TreeNode";
import { UploadStatus } from "./file-explorer/UploadStatus";

interface Props {
  cwd: string;
  onOpenFile: OpenFileHandler;
  refreshKey?: number;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  /** Files and folders (an uploaded folder is mentioned as `folder/`). */
  onAtMentions?: (entries: Array<{ path: string; isDir: boolean }>) => void;
  onUploadBusyChange?: (busy: boolean) => void;
  changesCollapsed: boolean;
  onChangesCountChange?: (count: number) => void;
  fileSearchOpen?: boolean;
  onFileSearchOpenChange?: (open: boolean) => void;
  /** Also list what Git ignores, dimmed (the explorer bar's switch). */
  showHidden?: boolean;
  /** Phone layout (the sidebar's `isMobile`): ⋯ always shown, the menu a bottom sheet. */
  mobile?: boolean;
  /** Shows a notice in the sidebar's toast (the one session archive uses). */
  onToast?: (toast: FileExplorerToast) => void;
  /**
   * "Show in Finder" (Explorer, file manager) in a row's menu: the entry
   * selected in its folder. Absent where the server cannot raise a window for
   * this browser. `reveal` resolves the message of a failure, or null.
   */
  fileManager?: { label: string; reveal: (path: string) => Promise<string | null> };
  /** An entry moved or was renamed here, so open tabs of it can follow. */
  onEntryMoved?: (from: string, to: string) => void;
  onEntryDeleted?: (path: string) => void;
}

export interface FileExplorerHandle {
  /** Files, or one folder with its subfolders. */
  openUploadPicker: (kind: "files" | "folder") => void;
  /** Starts naming a new folder at the top of the tree. */
  createFolder: () => void;
}

// React's types lack the folder picker's attribute.
const FOLDER_INPUT_PROPS = { webkitdirectory: "" } as React.InputHTMLAttributes<HTMLInputElement>;

export const FileExplorer = forwardRef<FileExplorerHandle, Props>(function FileExplorer({
  cwd,
  onOpenFile,
  refreshKey,
  onAtMention,
  onAtMentions,
  onUploadBusyChange,
  changesCollapsed,
  onChangesCountChange,
  fileSearchOpen = false,
  onFileSearchOpenChange,
  showHidden = false,
  onEntryMoved,
  onEntryDeleted,
  onToast,
  fileManager,
  mobile = false,
}, ref) {
  const { t } = useI18n();
  const toastRef = useRef(onToast);
  toastRef.current = onToast;
  const notify = useCallback((toast: FileExplorerToast) => toastRef.current?.(toast), []);

  const tree = useFileTree(cwd, refreshKey, showHidden);
  const changes = useGitChanges(cwd, tree.refreshToken, onChangesCountChange);
  const changesView = useChangesView();
  const search = useFileSearch(cwd, fileSearchOpen);
  const upload = useFileUpload({ cwd, tree, notify, onAtMentions, onUploadBusyChange });
  const dropZone = useDropZone();
  const manage = useFileManage({ cwd, mobile, tree, dropZone, notify, onEntryMoved, onEntryDeleted });
  const drop = useExplorerDrop({ cwd, zone: dropZone, manage: manage.api, prepareUpload: upload.prepareUpload });

  const { openPicker } = upload;
  const { setQuery } = search;
  const { startCreateFolder } = manage;
  useImperativeHandle(ref, () => ({
    openUploadPicker: openPicker,
    createFolder() {
      // The tree shows only without a search query; its row is at the top.
      setQuery("");
      startCreateFolder(cwd);
    },
  }), [cwd, openPicker, setQuery, startCreateFolder]);

  const rows = {
    cwd,
    onOpenFile,
    onAtMention,
    highlightedPaths: tree.highlightedPaths,
    gitStatusByPath: changes.statusByPath,
    changedDirectoryPaths: changes.changedDirectoryPaths,
    dropTargetPath: dropZone.targetPath,
    onDropFiles: drop.dropFiles,
    onDropTargetChange: dropZone.setTarget,
  };
  const treeView: TreeView = { ...rows, expandedPaths: tree.expandedPaths, onToggleExpanded: tree.toggleExpanded, refreshToken: tree.refreshToken, showHidden };
  const showsChanges = !changesCollapsed && changes.files.length > 0;
  const listed = !tree.loading && !tree.error;

  return (
    <FileManageContext.Provider value={manage.api}>
      <div
        className={`file-tree${mobile ? " is-mobile" : ""}`}
        // A column at least the panel's height, so the drop hint's auto margin can push it to the
        // panel's bottom while the tree is shorter.
        style={{ display: "flex", flexDirection: "column", minHeight: "100%" }}
        onDragEnter={drop.onDragEnter}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={drop.onDrop}
      >
        <input ref={upload.fileInputRef} type="file" multiple hidden onChange={upload.onPicked} />
        <input ref={upload.folderInputRef} type="file" hidden onChange={upload.onPicked} {...FOLDER_INPUT_PROPS} />
        {upload.busy && <UploadStatus upload={upload} />}

        {fileSearchOpen && <FileSearchPanel search={search} tree={rows} onClose={onFileSearchOpenChange ? () => onFileSearchOpenChange(false) : undefined} />}

        {showsChanges && <ChangesSection changes={changes} view={changesView} cwd={cwd} onOpenFile={onOpenFile} onAtMention={onAtMention} />}

        {!showsChanges && (!fileSearchOpen || !search.hasQuery) && (
          <div style={{ padding: "2px 4px" }}>
            {tree.loading ? (
              <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--text-dim)" }}>{t("files.loading")}</div>
            ) : tree.error ? (
              <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--danger)" }}>{tree.error}</div>
            ) : (
              <NewFolderRow directory={cwd} depth={0} />
            )}
            {listed && tree.roots.map((node) => <TreeNode key={node.fullPath} node={node} depth={0} tree={treeView} />)}
            {listed && tree.roots.length === 0 && (
              <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--text-dim)" }}>{t("files.noFiles")}</div>
            )}
          </div>
        )}
        {dropZone.active && <DropHint cwd={cwd} targetPath={dropZone.targetPath} moving={manage.api.draggingPath !== null} />}
        <FileRowMenu manage={manage} cwd={cwd} mobile={mobile} onAtMention={onAtMention} fileManager={fileManager} notify={notify} />
      </div>
    </FileManageContext.Provider>
  );
});
