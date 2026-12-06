// The files Git reports changed, above the tree: how many and the lines added and removed, then
// the files as a flat list (folder part dimmed) or as a folder tree. A row opens the file's diff.
import { useMemo } from "react";
import type { ChangesView } from "@/hooks/file-explorer/useChangesView";
import type { GitChanges } from "@/hooks/file-explorer/useGitChanges";
import { useI18n } from "@/hooks/useI18n";
import { changeRowLabel, changesByRelativePath, type OpenFileHandler } from "@/lib/files/file-explorer";
import { getFileName, getRelativeFilePath } from "@/lib/files/file-paths";
import type { GitFileStatus } from "@/lib/files/git-types";
import { buildSearchTree, type SearchTreeNode } from "@/lib/files/search-tree";
import type { ChangesViewMode } from "@/lib/session-sidebar/sidebar-prefs";
import { getFileIcon, FolderIcon } from "../FileIcons";
import { MentionIcon } from "../SidebarIcons";
import { GIT_STATUS_COLORS, GitStatusBadge } from "./FileBadges";

interface RowProps {
  cwd: string;
  onOpenFile: OpenFileHandler;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
}

export function ChangesSection({ changes, view, cwd, onOpenFile, onAtMention }: RowProps & { changes: GitChanges; view: ChangesView }) {
  const { t } = useI18n();
  const { files, lineStats } = changes;
  const { mode: viewMode, toggleMode: toggleViewMode, collapsed, toggleFolder } = view;
  const byRelativePath = useMemo(() => changesByRelativePath(cwd, files), [cwd, files]);
  const tree = useMemo(() => buildSearchTree([...byRelativePath.keys()]), [byRelativePath]);

  const toggleLabel = viewMode === "list" ? t("files.viewAsTree") : t("files.viewAsList");
  return (
    <div style={{ padding: "0 4px 2px" }}>
      <div
        aria-label={t("files.changeStats", { count: files.length, additions: lineStats.additions, deletions: lineStats.deletions })}
        style={{ display: "flex", alignItems: "center", gap: 6, height: "var(--row-height-compact)", padding: "0 8px 0 10px", fontSize: 12 }}
      >
        <span style={{ color: "var(--text-dim)" }}>{t("files.changedCount", { count: files.length })}</span>
        <span style={{ color: GIT_STATUS_COLORS.added, fontFamily: "var(--font-mono)" }}>+{lineStats.additions}</span>
        <span style={{ color: GIT_STATUS_COLORS.deleted, fontFamily: "var(--font-mono)" }}>-{lineStats.deletions}</span>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={toggleViewMode} title={toggleLabel} aria-label={toggleLabel} aria-pressed={viewMode === "tree"} className="file-tree-view-toggle">
          <ViewModeIcon mode={viewMode} />
        </button>
      </div>
      {viewMode === "tree" ? (
        <ChangesTreeRows nodes={tree} depth={0} statusByPath={byRelativePath} collapsed={collapsed} onToggle={toggleFolder} cwd={cwd} onOpenFile={onOpenFile} onAtMention={onAtMention} />
      ) : (
        files.map((status) => <ChangeRow key={status.filePath} status={status} cwd={cwd} onOpenFile={onOpenFile} onAtMention={onAtMention} />)
      )}
    </div>
  );
}

function ChangesTreeRows({ nodes, depth, statusByPath, collapsed, onToggle, ...row }: RowProps & {
  nodes: SearchTreeNode[];
  depth: number;
  statusByPath: Map<string, GitFileStatus>;
  collapsed: Set<string>;
  onToggle: (path: string, open: boolean) => void;
}) {
  return (
    <>
      {nodes.map((node) => {
        if (node.isDir) {
          const open = !collapsed.has(node.path);
          return (
            <div key={`dir:${node.path}`}>
              <ChangesFolderRow node={node} depth={depth} open={open} onToggle={onToggle} />
              {open && <ChangesTreeRows nodes={node.children} depth={depth + 1} statusByPath={statusByPath} collapsed={collapsed} onToggle={onToggle} {...row} />}
            </div>
          );
        }
        const status = statusByPath.get(node.path);
        if (!status) return null;
        return <ChangeRow key={status.filePath} status={status} depth={depth} treeMode {...row} />;
      })}
    </>
  );
}

function ChangeRow({ status, cwd, onOpenFile, onAtMention, depth = 0, treeMode = false }: RowProps & {
  status: GitFileStatus;
  depth?: number;
  treeMode?: boolean;
}) {
  const { t } = useI18n();
  const fileName = getFileName(status.filePath);
  const relativePath = getRelativeFilePath(status.filePath, cwd);
  // The folder part shortens first; the file name stays whole.
  const label = changeRowLabel(relativePath, fileName, treeMode);
  return (
    <div
      className="file-tree-row"
      onClick={() => onOpenFile(status.filePath, fileName, { modeHint: "diff" })}
      title={status.filePath}
      style={{
        display: "flex",
        alignItems: "center",
        gap: treeMode ? 4 : 6,
        paddingLeft: treeMode ? 8 + depth * 14 : 10,
        paddingRight: 8,
        height: "var(--row-height-compact)",
        cursor: "pointer",
        borderRadius: 4,
        userSelect: "none",
        position: "relative",
      }}
    >
      <GitStatusBadge status={status} t={t} />
      {treeMode && <span style={{ width: 10, flexShrink: 0 }} />}
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: 0.85 }}>{getFileIcon(fileName, 13)}</span>
      <span title={status.filePath} style={{ fontSize: 12, color: "var(--text)", display: "flex", alignItems: "center", minWidth: 0, flex: 1 }}>
        {label.directory && (
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: "0 1 auto", minWidth: 0, color: "var(--text-dim)" }}>
            {label.directory}
          </span>
        )}
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flexShrink: treeMode ? 1 : 0, maxWidth: "100%" }}>{label.name}</span>
      </span>
      {onAtMention && (
        <button
          type="button"
          // Its only action: shown without hover too, where there is none.
          className="file-tree-action file-tree-change-mention"
          onClick={(event) => {
            event.stopPropagation();
            onAtMention(relativePath, false);
          }}
          title={t("files.insertPath")}
          aria-label={t("files.insertPath")}
        >
          <MentionIcon size={13} />
        </button>
      )}
    </div>
  );
}

function ChangesFolderRow({ node, depth, open, onToggle }: { node: SearchTreeNode; depth: number; open: boolean; onToggle: (path: string, open: boolean) => void }) {
  return (
    <div
      className="file-tree-row"
      onClick={() => onToggle(node.path, !open)}
      title={node.path}
      style={{ display: "flex", alignItems: "center", gap: 4, paddingLeft: 8 + depth * 14, paddingRight: 8, height: "var(--row-height-compact)", cursor: "pointer", borderRadius: 4, userSelect: "none" }}
    >
      <svg
        width="10" height="10" viewBox="0 0 10 10" fill="none"
        stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
        style={{ flexShrink: 0, transform: open ? "rotate(90deg)" : "none", transition: "transform 0.1s" }}
        aria-hidden="true"
      >
        <polyline points="3 2 7 5 3 8" />
      </svg>
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}><FolderIcon size={14} open={open} /></span>
      <span style={{ fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{node.name}</span>
    </div>
  );
}

/** The other view's icon: a list in the tree view, a tree in the list view. */
function ViewModeIcon({ mode }: { mode: ChangesViewMode }) {
  if (mode === "tree") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 6h13" /><path d="M8 12h13" /><path d="M8 18h13" />
        <path d="M3 6h.01" /><path d="M3 12h.01" /><path d="M3 18h.01" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3v12" /><path d="M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M9 12h6" /><path d="M12 12v3" />
    </svg>
  );
}
