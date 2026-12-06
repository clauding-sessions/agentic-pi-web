// The text viewer's toolbar (path, size, live dot, mode switch, mention, wrap, download) and the bar that loads the
// next chunk of a file read in parts.

import { getRelativeFilePath } from "@/lib/files/file-paths";
import type { FileViewerDisplayMode as DisplayMode } from "@/lib/file-viewer/state";
import type { SelectedLineRange } from "@/lib/file-viewer/source-lines";
import { formatSize } from "@/lib/file-viewer/format";
import type { DiffLayout } from "@/hooks/file-viewer/useDiffLayout";
import { useI18n } from "@/hooks/useI18n";
import { MentionIcon } from "@/components/SidebarIcons";
import { DownloadLink } from "./DownloadLink";

const DISPLAY_MODE_LABELS: Record<DisplayMode, string> = {
  source: "Source",
  preview: "Preview",
  diff: "Diff",
};

export function FileViewerToolbar({
  filePath,
  cwd,
  sourceSessionId,
  metadata,
  watching,
  isDeletedDiff,
  isBinary,
  displayModes,
  effectiveDisplayMode,
  onDisplayMode,
  diffLayout,
  wrapLines,
  onToggleWrapLines,
  selectedLineRange,
  onMentionLines,
  onAtMention,
}: {
  filePath: string;
  cwd: string | undefined;
  sourceSessionId: string | null | undefined;
  /** Language, line count and size; or that the file is binary or deleted. */
  metadata: string;
  watching: boolean;
  isDeletedDiff: boolean;
  isBinary: boolean;
  displayModes: DisplayMode[];
  effectiveDisplayMode: DisplayMode;
  onDisplayMode: (mode: DisplayMode) => void;
  diffLayout: DiffLayout;
  wrapLines: boolean;
  onToggleWrapLines: () => void;
  selectedLineRange: SelectedLineRange | null;
  /** Mentions the selected lines in the chat; absent where the page takes no line mention. */
  onMentionLines: ((lineRange: SelectedLineRange) => void) | undefined;
  /** Mentions the whole file in the chat. */
  onAtMention: (() => void) | undefined;
}) {
  const { t } = useI18n();
  return (
    <div
      className="file-viewer-toolbar"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "5px 12px",
        borderBottom: "1px solid var(--border)",
        fontSize: 11,
        color: "var(--text-dim)",
        background: "var(--bg)",
        flexShrink: 0,
      }}
    >
      <span className="file-viewer-path" style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
        {getRelativeFilePath(filePath, cwd)}
      </span>

      <span className="file-viewer-meta" title={metadata}>{metadata}</span>
      {!isDeletedDiff && (
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          aria-label={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          className="file-viewer-live-indicator"
          style={{
            background: watching ? "var(--success)" : "var(--border)",
            boxShadow: watching ? "0 0 4px #4ade80" : "none",
          }}
        />
      )}

      <div className="file-viewer-controls">
        {displayModes.length > 1 && (
          <div className="file-viewer-mode-switch" aria-label={t("i18n.fileViewMode")}>
            {displayModes.map((mode) => {
              const active = effectiveDisplayMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onDisplayMode(mode)}
                  title={mode === "diff" ? t("i18n.compareHead") : undefined}
                  aria-pressed={active}
                  className="file-viewer-mode-button"
                  style={{
                    background: active ? "var(--bg-selected)" : "transparent",
                    color: active ? "var(--text)" : "var(--text-muted)",
                  }}
                >
                  {DISPLAY_MODE_LABELS[mode]}
                </button>
              );
            })}
          </div>
        )}

        <div className="file-viewer-actions">
          {(onAtMention || onMentionLines) && (
            <button
              type="button"
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                // Mention selected lines when a range is active (and line
                // mention is wired up); otherwise fall back to a whole-file
                // @mention. Same button, behavior follows the selection.
                if (selectedLineRange && onMentionLines) {
                  onMentionLines(selectedLineRange);
                } else {
                  onAtMention?.();
                }
              }}
              title={
                selectedLineRange && onMentionLines
                  ? `${t("i18n.mentionSelectedLines")} (L${selectedLineRange.startLine}${selectedLineRange.startLine !== selectedLineRange.endLine ? `-L${selectedLineRange.endLine}` : ""})`
                  : t("files.insertPath")
              }
              aria-label={t("files.mention")}
              disabled={!onAtMention && !onMentionLines}
              className="file-viewer-icon-button"
            >
              <MentionIcon size={14} />
            </button>
          )}
          {/* A split diff always wraps (see SplitDiffView): no wrap choice to offer there. */}
          {(effectiveDisplayMode === "source" || (effectiveDisplayMode === "diff" && diffLayout === "stacked")) && !isBinary && (
            <button
              type="button"
              onClick={onToggleWrapLines}
              title={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
              aria-label={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
              aria-pressed={wrapLines}
              className="file-viewer-icon-button"
              style={{
                background: wrapLines ? "var(--bg-selected)" : "transparent",
                color: wrapLines ? "var(--text)" : "var(--text-muted)",
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h18" />
                <path d="M3 12h15a3 3 0 1 1 0 6h-4" />
                <path d="m16 16-2 2 2 2" />
                <path d="M3 18h7" />
              </svg>
            </button>
          )}
        </div>

        {!isDeletedDiff && <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} />}
      </div>
    </div>
  );
}

/** How much of a file read in parts is loaded, and Load more. */
export function FileViewerLoadMore({ loaded, size, loading, onLoadMore }: {
  loaded: number;
  size: number;
  loading: boolean;
  onLoadMore: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      className="file-viewer-load-more"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
        padding: "5px 8px",
        border: "1px solid var(--border)",
        borderRadius: 6,
        color: "var(--text-dim)",
        fontSize: 11,
      }}
    >
      <span>{formatSize(loaded)} / {formatSize(size)}</span>
      <button
        type="button"
        className="file-viewer-mode-button"
        disabled={loading}
        onClick={onLoadMore}
      >
        {loading ? t("i18n.loading") : t("i18n.loadMore")}
      </button>
    </div>
  );
}
