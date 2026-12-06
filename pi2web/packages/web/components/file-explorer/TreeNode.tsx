// One entry of the file tree and, when it is an open folder, its entries below it. A row opens
// its file or folds its folder, takes drops (files to upload, a dragged row to move), and offers
// Mention and ⋯ (hidden until hovered, as a session row's; on a phone ⋯ stays).
import { useContext, useEffect, type DragEvent, type MouseEvent } from "react";
import { useFolderListing } from "@/hooks/file-explorer/useFolderListing";
import { FileManageContext, type FileManageApi } from "@/hooks/file-explorer/useFileManage";
import { droppedItems } from "@/hooks/useDragDrop";
import { useI18n } from "@/hooks/useI18n";
import { elementAnchor, type FileNode, type HiddenReason, type OpenFileHandler } from "@/lib/files/file-explorer";
import { FILE_ENTRY_DRAG_MIME, fileEntryDragData } from "@/lib/files/file-entry-drag";
import { getFileDirectory, getRelativeFilePath, normalizeFilePathSlashes } from "@/lib/files/file-paths";
import type { DroppedItem } from "@/lib/files/file-upload";
import type { GitFileStatus } from "@/lib/files/git-types";
import type { SidebarMenuAnchor } from "@/lib/session-sidebar/sidebar-menu-placement";
import { buildAtMentionText } from "@pi2web/shared/file-fuzzy";
import { getFileIcon, FolderIcon } from "../FileIcons";
import { MentionIcon, MoreIcon } from "../SidebarIcons";
import { GitStatusBadge, OutsideLinkIcon } from "./FileBadges";
import { InlineNameInput, NewFolderRow } from "./InlineNameInput";

/** What every row of one tree shares. */
export interface TreeView {
  cwd: string;
  onOpenFile: OpenFileHandler;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  expandedPaths: Set<string>;
  onToggleExpanded: (fullPath: string, open: boolean) => void;
  /** Changes on each refresh; unset where the rows never list again (search results). */
  refreshToken?: string;
  highlightedPaths: Set<string>;
  gitStatusByPath: Map<string, GitFileStatus>;
  changedDirectoryPaths: Set<string>;
  showHidden?: boolean;
  dropTargetPath?: string | null;
  onDropFiles?: (directory: string, items: DroppedItem[]) => void;
  onDropTargetChange?: (path: string | null) => void;
}

// A folder hovered this long during a drag opens, so a deep target is reachable.
const DRAG_EXPAND_DELAY_MS = 600;
// Listed only while the explorer shows ignored files: dimmed like VS Code's ignored entries, the
// reason in the name's tooltip.
const HIDDEN_ENTRY_OPACITY = 0.55;
const HIDDEN_REASON_KEYS = {
  ignored: "files.hiddenIgnored",
  excluded: "files.hiddenExcluded",
} as const satisfies Record<HiddenReason, string>;
const indent = (depth: number) => 8 + depth * 14;

export function TreeNode({ node, depth, parentHidden, tree }: {
  node: FileNode;
  depth: number;
  /** Set inside a hidden directory: Git has no answer there, so its entries inherit the reason. */
  parentHidden?: HiddenReason;
  tree: TreeView;
}) {
  const { t } = useI18n();
  const manage = useContext(FileManageContext);
  const { expandedPaths, onToggleExpanded, onOpenFile, dropTargetPath, showHidden = false } = tree;
  const open = expandedPaths.has(node.fullPath);
  const listing = useFolderListing(node, { open, showHidden, refreshToken: tree.refreshToken });
  const { loaded, pendingLinkTarget } = listing;
  const renaming = manage?.renamingPath === node.fullPath;
  const hidden = node.hidden ?? parentHidden;
  const isDropTarget = node.isDir && dropTargetPath === node.fullPath;

  const handleClick = () => {
    if (!node.isDir) {
      onOpenFile(node.fullPath, node.name);
      return;
    }
    onToggleExpanded(node.fullPath, !open);
    if (!open && !loaded && !pendingLinkTarget) void listing.loadChildren();
  };

  // A dragged row hovering a closed folder opens it after a moment.
  const dragging = manage?.draggingPath != null;
  useEffect(() => {
    if (!isDropTarget || !dragging || open || pendingLinkTarget) return;
    const timer = setTimeout(() => onToggleExpanded(node.fullPath, true), DRAG_EXPAND_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isDropTarget, dragging, open, pendingLinkTarget, node.fullPath, onToggleExpanded]);

  const openMenuAtPointer = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    // The keyboard's context-menu key reports no pointer position.
    const anchor: SidebarMenuAnchor = event.clientX === 0 && event.clientY === 0
      ? elementAnchor(event.currentTarget)
      : { kind: "point", x: event.clientX, y: event.clientY };
    manage?.openMenu(node, anchor, null);
  };

  return (
    <div>
      <div
        className={`file-tree-row${manage?.menuPath === node.fullPath ? " is-menu-open" : ""}`}
        onClick={handleClick}
        onContextMenu={manage && !renaming ? openMenuAtPointer : undefined}
        draggable={Boolean(manage) && !renaming}
        {...rowDragHandlers(node, tree, manage)}
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          gap: 4,
          paddingLeft: indent(depth),
          paddingRight: 8,
          height: "var(--row-height-compact)",
          cursor: "pointer",
          opacity: manage?.draggingPath === node.fullPath ? 0.5 : 1,
          // The hover's fill is the stylesheet's (.file-tree-row:hover).
          background: isDropTarget ? "color-mix(in srgb, var(--accent) 16%, transparent)" : undefined,
          outline: isDropTarget ? "1px dashed var(--accent)" : "none",
          outlineOffset: -1,
          borderRadius: 4,
          userSelect: "none",
        }}
      >
        {node.isDir ? <Chevron open={open} /> : <span style={{ width: 10, flexShrink: 0 }} />}
        <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: hidden ? HIDDEN_ENTRY_OPACITY : 1 }}>
          {node.isDir ? <FolderIcon size={14} open={open} /> : getFileIcon(node.name, 14)}
        </span>
        {renaming && manage ? (
          <InlineNameInput initial={node.name} isDir={node.isDir} onSubmit={(name) => manage.submitRename(node, name)} onCancel={manage.cancelEdit} />
        ) : (
          <span
            data-hidden-reason={hidden}
            style={{
              fontSize: 12,
              color: hidden ? "var(--text-muted)" : "var(--text)",
              opacity: hidden ? HIDDEN_ENTRY_OPACITY : 1,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              flex: 1,
            }}
            title={hidden ? `${node.fullPath}\n${t(HIDDEN_REASON_KEYS[hidden])}` : node.fullPath}
          >
            {node.name}
          </span>
        )}
        <RowMarkers node={node} tree={tree} pendingLinkTarget={pendingLinkTarget} />
        {listing.loading && (
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2" strokeLinecap="round">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4" />
          </svg>
        )}
        {!renaming && (tree.onAtMention || manage) && <RowActions node={node} tree={tree} manage={manage} />}
      </div>
      {node.isDir && open && pendingLinkTarget && (
        <OutsideLinkPrompt node={node} depth={depth} target={pendingLinkTarget} listing={listing} />
      )}
      {node.isDir && open && !pendingLinkTarget && (
        <div>
          <NewFolderRow directory={node.fullPath} depth={depth + 1} />
          {listing.children.map((child) => (
            <TreeNode key={child.fullPath} node={child} depth={depth + 1} parentHidden={hidden} tree={tree} />
          ))}
          {listing.children.length === 0 && loaded && !listing.loadError && (
            <div style={{ paddingLeft: indent(depth + 1), fontSize: 11, color: "var(--text-dim)", height: "var(--row-height-compact)", display: "flex", alignItems: "center" }}>
              {t("files.emptyFolder")}
            </div>
          )}
          {listing.loadError && (
            <div role="alert" style={{ paddingLeft: indent(depth + 1), paddingRight: 8, paddingTop: 3, paddingBottom: 3, fontSize: 11, color: "var(--danger)", wordBreak: "break-word" }}>
              {listing.loadError}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A row's drag and drop. Dragged, it carries its @ mention (dropped onto the composer) and can
 * move; a dragged row over it lands in its folder (a file's: its own folder); files from the
 * desktop land in a folder row.
 */
function rowDragHandlers(node: FileNode, tree: TreeView, manage: FileManageApi | null) {
  const { cwd, onDropTargetChange, onDropFiles } = tree;
  const moveTarget = node.isDir ? node.fullPath : getFileDirectory(node.fullPath);
  const movingRow = (event: DragEvent) => Boolean(manage?.draggingPath) && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME);
  return {
    onDragStart: manage ? (event: DragEvent) => {
      const mention = buildAtMentionText(getRelativeFilePath(node.fullPath, cwd), node.isDir);
      event.dataTransfer.setData(FILE_ENTRY_DRAG_MIME, fileEntryDragData(node.fullPath, mention));
      event.dataTransfer.setData("text/plain", mention);
      event.dataTransfer.effectAllowed = "copyMove";
      manage.startDrag(node.fullPath);
    } : undefined,
    onDragEnd: manage ? () => manage.endDrag() : undefined,
    onDragOver: (event: DragEvent) => {
      if (manage && movingRow(event)) {
        event.stopPropagation();
        if (!manage.canDropInto(moveTarget)) {
          event.dataTransfer.dropEffect = "none";
          onDropTargetChange?.(null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        onDropTargetChange?.(moveTarget);
        return;
      }
      if (!node.isDir || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
      onDropTargetChange?.(node.fullPath);
    },
    onDrop: (event: DragEvent) => {
      if (manage && movingRow(event)) {
        event.preventDefault();
        event.stopPropagation();
        onDropTargetChange?.(null);
        if (manage.canDropInto(moveTarget)) manage.moveInto(moveTarget);
        else manage.endDrag();
        return;
      }
      if (!node.isDir || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.stopPropagation();
      onDropTargetChange?.(null);
      onDropFiles?.(node.fullPath, droppedItems(event.dataTransfer));
    },
  };
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="10" height="10" viewBox="0 0 10 10" fill="none"
      stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      style={{ flexShrink: 0, transform: open ? "rotate(90deg)" : "none", transition: "transform 0.1s" }}
    >
      <polyline points="3 2 7 5 3 8" />
    </svg>
  );
}

const MARKER_BOX = { width: 14, height: 14, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" } as const;

/** After the name: an outside link, a newly uploaded entry, its Git status, a folder holding changes. */
function RowMarkers({ node, tree, pendingLinkTarget }: { node: FileNode; tree: TreeView; pendingLinkTarget: string | null }) {
  const { t } = useI18n();
  const path = normalizeFilePathSlashes(node.fullPath);
  const gitStatus = tree.gitStatusByPath.get(path);
  const containsGitChanges = node.isDir && (gitStatus !== undefined || tree.changedDirectoryPaths.has(path));
  return (
    <span className="file-tree-meta">
      {pendingLinkTarget && (
        <span title={t("files.outsideLink", { target: pendingLinkTarget })} aria-label={t("files.outsideLink", { target: pendingLinkTarget })} style={{ ...MARKER_BOX, color: "var(--text-dim)" }}>
          <OutsideLinkIcon />
        </span>
      )}
      {tree.highlightedPaths.has(node.fullPath) && (
        <span title={t("files.newlyUploaded")} aria-label={t("files.newlyUploaded")} style={MARKER_BOX}>
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#3b82f6" }} />
        </span>
      )}
      {!node.isDir && gitStatus && <GitStatusBadge status={gitStatus} t={t} />}
      {containsGitChanges && (
        <span title={t("files.containsChangedFiles")} aria-label={t("files.containsChangedFiles")} style={MARKER_BOX}>
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#d6a84b" }} />
        </span>
      )}
    </span>
  );
}

/** Mention (not on a phone: it is in the menu there) and ⋯. */
function RowActions({ node, tree, manage }: { node: FileNode; tree: TreeView; manage: FileManageApi | null }) {
  const { t } = useI18n();
  const { onAtMention, cwd } = tree;
  const menuOpen = manage?.menuPath === node.fullPath;
  return (
    <span className="file-tree-actions">
      {onAtMention && !manage?.mobile && (
        <button
          type="button"
          className="file-tree-action file-tree-quick-action"
          onClick={(event) => {
            event.stopPropagation();
            onAtMention(getRelativeFilePath(node.fullPath, cwd), node.isDir);
          }}
          title={t("files.insertPath")}
          aria-label={t("files.insertPath")}
        >
          <MentionIcon size={13} />
        </button>
      )}
      {manage && (
        <button
          type="button"
          className={`file-tree-action file-tree-more-action${menuOpen ? " is-active" : ""}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation();
            manage.openMenu(node, elementAnchor(event.currentTarget), event.currentTarget);
          }}
          title={t("files.more")}
          aria-label={t("files.more")}
        >
          <MoreIcon size={14} />
        </button>
      )}
    </span>
  );
}

/** An open link that leads outside the project: where it goes, and Allow browsing. */
function OutsideLinkPrompt({ node, depth, target, listing }: {
  node: FileNode;
  depth: number;
  target: string;
  listing: Pick<ReturnType<typeof useFolderListing>, "allowLink" | "allowingLink" | "allowLinkError">;
}) {
  const { t } = useI18n();
  const { allowLink, allowingLink, allowLinkError } = listing;
  return (
    <div
      style={{
        paddingLeft: indent(depth + 1),
        paddingRight: 8,
        paddingTop: 3,
        paddingBottom: 5,
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: 4,
        fontSize: 11,
        color: "var(--text-dim)",
      }}
    >
      <span style={{ wordBreak: "break-all" }}>{t("files.outsideLink", { target })}</span>
      {node.outsideLinkEncloses && <span style={{ color: "var(--warning)" }}>{t("files.outsideLinkEncloses")}</span>}
      <button
        type="button"
        onClick={allowLink}
        disabled={allowingLink}
        title={t("files.allowOutsideLinkTitle", { target })}
        style={{
          height: "var(--row-button-compact)",
          padding: "0 8px",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          borderRadius: 4,
          color: "var(--accent)",
          cursor: allowingLink ? "default" : "pointer",
          opacity: allowingLink ? 0.6 : 1,
          fontSize: 11,
          fontWeight: 600,
          whiteSpace: "nowrap",
        }}
      >
        {t("files.allowOutsideLink")}
      </button>
      {allowLinkError && <span role="alert" style={{ color: "var(--danger)", wordBreak: "break-word" }}>{allowLinkError}</span>}
    </div>
  );
}
