// The explorer's search: the field (Escape closes it) and its matches as a tree.
import type { FileSearch } from "@/hooks/file-explorer/useFileSearch";
import { useI18n } from "@/hooks/useI18n";
import { TreeNode, type TreeView } from "./TreeNode";

export function FileSearchPanel({ search, tree, onClose }: {
  search: FileSearch;
  /** The rows' shared view, without the explorer's open folders: the results keep their own. */
  tree: Omit<TreeView, "expandedPaths" | "onToggleExpanded" | "refreshToken" | "showHidden">;
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const { query, setQuery, hasQuery, loading, failed, paths } = search;
  const resultTree: TreeView = { ...tree, expandedPaths: search.expanded, onToggleExpanded: search.toggleExpanded };
  const note = { padding: "6px 2px", fontSize: 10 } as const;
  return (
    <div style={{ padding: "2px 8px 6px" }}>
      <div style={{ position: "relative" }}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", color: "var(--text-dim)", pointerEvents: "none" }}>
          <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
        </svg>
        <input
          ref={search.inputRef}
          id="file-search-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            // Handled here: the debug panel and other document listeners leave this Escape alone.
            event.preventDefault();
            onClose?.();
          }}
          placeholder={t("sidebar.searchFilesPlaceholder")}
          aria-label={t("sidebar.searchFiles")}
          style={{ width: "100%", boxSizing: "border-box", padding: "6px 24px", border: "1px solid var(--border)", borderRadius: 8, outline: "none", background: "var(--bg)", color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 11 }}
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            title={t("sidebar.clearSearch")}
            aria-label={t("sidebar.clearSearch")}
            style={{ position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)", display: "flex", alignItems: "center", justifyContent: "center", width: 18, height: 18, padding: 0, border: "none", borderRadius: 4, background: "none", color: "var(--text-dim)", cursor: "pointer" }}
            onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; }}
            onMouseLeave={(event) => { event.currentTarget.style.background = "none"; event.currentTarget.style.color = "var(--text-dim)"; }}
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 6 6 18" /><path d="m6 6 12 12" />
            </svg>
          </button>
        )}
      </div>
      {hasQuery && (
        <div style={{ paddingTop: 3 }}>
          {loading && <div role="status" style={{ ...note, color: "var(--text-dim)" }}>{t("sidebar.searchingFiles")}</div>}
          {!loading && failed && <div role="alert" style={{ ...note, color: "var(--danger)" }}>{t("i18n.networkError")}</div>}
          {!loading && !failed && paths.length === 0 && <div style={{ ...note, color: "var(--text-dim)" }}>{t("sidebar.noMatchingFiles")}</div>}
          {!loading && !failed && paths.length > 0 && (
            <div>
              {search.roots.map((node) => <TreeNode key={`${query}:${node.fullPath}`} node={node} depth={0} tree={resultTree} />)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
