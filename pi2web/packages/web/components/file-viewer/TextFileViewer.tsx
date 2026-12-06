// A text file in the viewer: its Source (highlighted, or plain rows past SOURCE_HIGHLIGHT_MAX_LINES), a Preview for
// Markdown, HTML and tables, and the Diff against HEAD. Loading, the watch, the remembered state, line selection and
// the scroll on opening live in hooks/file-viewer/; this component picks the view and lays it out.

import { useCallback, useMemo, useRef, useState } from "react";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light";
import { vs } from "react-syntax-highlighter/dist/cjs/styles/prism";
import { useTheme } from "@/hooks/useTheme";
import { usePrismLanguages } from "@/hooks/usePrismLanguages";
import { useI18n } from "@/hooks/useI18n";
import { useDiffLayout } from "@/hooks/file-viewer/useDiffLayout";
import { useFileText } from "@/hooks/file-viewer/useFileText";
import { useFileViewerState } from "@/hooks/file-viewer/useFileViewerState";
import { useGitDiff } from "@/hooks/file-viewer/useGitDiff";
import { useHtmlPreviewSource } from "@/hooks/file-viewer/useHtmlPreviewSource";
import { useScrollRestore } from "@/hooks/file-viewer/useScrollRestore";
import { useSourceLineSelection } from "@/hooks/file-viewer/useSourceLineSelection";
import { HTML_PREVIEW_MAX_BYTES } from "@/lib/files/file-types";
import { getFileName, getRelativeFilePath } from "@/lib/files/file-paths";
import { injectSandboxedHtmlPolyfill } from "@/lib/file-viewer/html-sandbox-polyfill";
import { isDelimitedTablePath } from "@/lib/file-viewer/delimited-table";
import { fileUrl } from "@/lib/api/files";
import type { FileViewerDisplayMode as DisplayMode } from "@/lib/file-viewer/state";
import type { FileViewerProps } from "@/lib/file-viewer/props";
import { sourceLineClassName } from "@/lib/file-viewer/source-lines";
import { formatSize } from "@/lib/file-viewer/format";
import { DelimitedTable } from "@/components/DelimitedTable";
import { MemoizedDiffView } from "./DiffView";
import { FileViewerLoadMore, FileViewerToolbar } from "./FileViewerToolbar";
import { MarkdownPreview } from "./MarkdownPreview";
import {
  FILE_CODE_STYLE,
  FILE_LINE_NUMBER_STYLE,
  FILE_PINNED_LINE_NUMBER_STYLE,
  fileViewerDarkTheme,
  SOURCE_HIGHLIGHT_MAX_LINES,
  SourceCodeRenderer,
} from "./SourceCode";

export function TextFileViewer({
  filePath,
  cwd,
  sourceSessionId,
  onOpenFile,
  onMentionLines,
  onAtMention,
  gitRefreshKey,
  initialDisplayMode,
  initialState,
  initialLines,
  onStateChange,
  watchEnabled = true,
}: FileViewerProps) {
  const { isDark } = useTheme();
  const { t } = useI18n();
  const { gitDiff, gitDiffLoading, gitDiffResolved, fetchGitDiff } = useGitDiff(cwd, filePath, sourceSessionId, gitRefreshKey);
  const { data, loading, loadingMore, error, watching, loadMore } = useFileText(filePath, sourceSessionId, watchEnabled, fetchGitDiff);
  const contentRef = useRef<HTMLDivElement | null>(null);
  // The content box as state too, so its width can choose the diff's columns.
  const [contentBox, setContentBox] = useState<HTMLDivElement | null>(null);
  const attachContentBox = useCallback((element: HTMLDivElement | null) => {
    contentRef.current = element;
    setContentBox(element);
  }, []);
  const diffLayout = useDiffLayout(contentBox);
  // The lines a link opened this viewer at, kept for its life: the tab forgets
  // them once the viewer reports its state, so a later remount restores the
  // reader's own scroll instead of jumping back.
  const [targetLines] = useState(initialLines);

  const isBinary = data?.binary === true;
  const isDelimitedTable = !isBinary && isDelimitedTablePath(filePath);
  const diffPatch = gitDiff?.supported === true && typeof gitDiff.patch === "string" ? gitDiff.patch : null;
  const hasGitDiff = diffPatch !== null;
  const isDeletedDiff = hasGitDiff && gitDiff?.status === "deleted";
  const {
    requestedInitialDisplayMode,
    displayMode,
    wrapLines,
    updateDisplayMode,
    toggleWrapLines,
    recordScroll,
    viewerStateRef,
    scrollRestorePendingRef,
  } = useFileViewerState({
    filePath,
    sourceSessionId,
    initialState,
    initialDisplayMode,
    onStateChange,
    data,
    isDelimitedTable,
    gitDiffResolved,
    hasGitDiff,
  });
  const htmlFull = useHtmlPreviewSource(filePath, sourceSessionId, data, displayMode);

  const viewerContent = data?.content ?? "";
  const sourceLines = useMemo(() => viewerContent.split("\n"), [viewerContent]);
  const language = data?.language ?? "text";
  // Plain text needs no Prism languages; any other file loads them once.
  const prismReady = usePrismLanguages(Boolean(data) && language !== "text");
  const isHtml = !isBinary && language === "html";
  const isMarkdown = !isBinary && language === "markdown";
  // A table shows a loaded prefix too, without its cut last record; an HTML
  // preview fetches the whole file up to HTML_PREVIEW_MAX_BYTES.
  const hasPreview = isDelimitedTable || (isHtml
    ? !!data && (!data.truncated || data.size <= HTML_PREVIEW_MAX_BYTES)
    : isMarkdown && !data?.truncated);
  const effectiveDisplayMode = isDeletedDiff ? "diff" : displayMode;
  const rawHtml = data?.truncated ? htmlFull?.text : viewerContent;
  const htmlPreview = useMemo(
    () => isHtml && effectiveDisplayMode === "preview" ? injectSandboxedHtmlPolyfill(rawHtml ?? "") : "",
    [isHtml, effectiveDisplayMode, rawHtml],
  );
  // A partly loaded HTML file previews whole, so Load more belongs to its source view.
  const showLoadMore = !!data?.truncated && !(isHtml && effectiveDisplayMode === "preview");
  const useLightweightSource = sourceLines.length > SOURCE_HIGHLIGHT_MAX_LINES
    && !(effectiveDisplayMode === "diff" && hasGitDiff)
    && !(effectiveDisplayMode === "preview" && hasPreview);
  // react-syntax-highlighter rebuilds every token element on each render, which
  // costs hundreds of milliseconds on large files. Cache the rendered trees so
  // unrelated re-renders (panel open/close, selection changes) reuse them as-is.
  const highlightedSource = useMemo(
    () => (
      <SyntaxHighlighter
        className={wrapLines ? "file-source-view is-wrapped" : "file-source-view"}
        language={language === "text" || !prismReady ? "plaintext" : language}
        style={isDark ? fileViewerDarkTheme : vs}
        showLineNumbers
        lineNumberStyle={{
          ...FILE_PINNED_LINE_NUMBER_STYLE,
        }}
        customStyle={{
          margin: 0,
          padding: 0,
          border: 0,
          backgroundColor: "var(--bg)",
          ...FILE_CODE_STYLE,
          width: wrapLines ? "100%" : "max-content",
          minWidth: "100%",
          minHeight: "100%",
          overflow: "visible",
        }}
        codeTagProps={{
          style: {
            fontFamily: "var(--font-mono)",
            fontWeight: "var(--font-mono-weight)",
            overflowWrap: wrapLines ? "anywhere" : "normal",
          },
        }}
        renderer={(rendererProps) => (
          <SourceCodeRenderer {...rendererProps} wrapLines={wrapLines} targetLines={targetLines} />
        )}
        wrapLongLines={wrapLines}
      >
        {viewerContent}
      </SyntaxHighlighter>
    ),
    [isDark, language, prismReady, targetLines, viewerContent, wrapLines],
  );
  const lightweightSourceLines = useMemo(
    () => useLightweightSource ? sourceLines.map((line, lineIndex) => (
      <span
        className={sourceLineClassName(lineIndex + 1, targetLines)}
        data-line-number={lineIndex + 1}
        key={`source-line-${lineIndex}`}
        style={{ display: "flex", minWidth: "100%" }}
      >
        <span aria-hidden="true" style={FILE_LINE_NUMBER_STYLE}>
          {lineIndex + 1}
        </span>
        <span
          className="file-source-line-content"
          style={{
            flex: "1 1 auto",
            minWidth: 0,
            overflowWrap: wrapLines ? "anywhere" : "normal",
            whiteSpace: wrapLines ? "pre-wrap" : "pre",
          }}
        >
          {line}
        </span>
      </span>
    )) : null,
    [sourceLines, targetLines, useLightweightSource, wrapLines],
  );

  const { selectedLineRange, mentionLineRange } = useSourceLineSelection({
    contentRef,
    content: data?.content,
    displayMode,
    filePath,
    cwd,
    onMentionLines,
  });
  useScrollRestore({
    contentRef,
    viewerStateRef,
    scrollRestorePendingRef,
    data,
    loading,
    loadingMore,
    loadMore,
    error,
    lineCount: sourceLines.length,
    targetLines,
    displayMode,
    effectiveDisplayMode,
    requestedInitialDisplayMode,
    gitDiffResolved,
    hasGitDiff,
    isBinary,
    isDeletedDiff,
  });

  if (loading || (requestedInitialDisplayMode === "diff" && gitDiffLoading && !data)) {
    return (
      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 13 }}>
        {t("i18n.loading")}
      </div>
    );
  }

  if (error && !isDeletedDiff) {
    return (
      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--danger)", fontSize: 13 }}>
        {error}
      </div>
    );
  }

  if (!data && !isDeletedDiff) return null;

  const displayModes: DisplayMode[] = isDeletedDiff
    ? ["diff"]
    : [
        "source",
        ...(hasPreview ? ["preview" as const] : []),
        ...(hasGitDiff ? ["diff" as const] : []),
      ];
  // Without data, only a deleted file's diff is left to show.
  const metadata = isDeletedDiff || !data
    ? t("files.deleted")
    : isBinary
      ? `${t("files.binary")} · ${formatSize(data.size)}`
      : `${language} · ${sourceLines.length} lines · ${formatSize(data.size)}`;

  return (
    <div className="file-viewer-shell" style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden", position: "relative" }}>
      <FileViewerToolbar
        filePath={filePath}
        cwd={cwd}
        sourceSessionId={sourceSessionId}
        metadata={metadata}
        watching={watching}
        isDeletedDiff={isDeletedDiff}
        isBinary={isBinary}
        displayModes={displayModes}
        effectiveDisplayMode={effectiveDisplayMode}
        onDisplayMode={updateDisplayMode}
        diffLayout={diffLayout}
        wrapLines={wrapLines}
        onToggleWrapLines={toggleWrapLines}
        selectedLineRange={selectedLineRange}
        onMentionLines={onMentionLines ? mentionLineRange : undefined}
        onAtMention={onAtMention ? () => onAtMention(getRelativeFilePath(filePath, cwd), false) : undefined}
      />

      {showLoadMore && data?.truncated && (
        <FileViewerLoadMore
          loaded={data.nextOffset}
          size={data.size}
          loading={loadingMore}
          onLoadMore={() => loadMore(data.nextOffset)}
        />
      )}

      <div
        ref={attachContentBox}
        className="file-viewer-content"
        onScroll={(event) => recordScroll(event.currentTarget)}
        style={{ flex: 1, overflow: "auto", background: "var(--bg)", paddingBottom: showLoadMore ? 48 : undefined }}
      >
        {effectiveDisplayMode === "diff" && diffPatch !== null ? (
          <MemoizedDiffView
            patch={diffPatch}
            wrapLines={wrapLines}
            language={language}
            prismReady={prismReady}
            isDark={isDark}
            layout={diffLayout}
          />
        ) : isHtml && effectiveDisplayMode === "preview" && data?.truncated && !htmlFull?.text ? (
          <div style={{ padding: 24, color: "var(--text-dim)", fontSize: 12 }}>
            {htmlFull?.error ?? t("i18n.loading")}
          </div>
        ) : isHtml && effectiveDisplayMode === "preview" ? (
          <iframe
            srcDoc={htmlPreview}
            sandbox="allow-scripts"
            style={{ width: "100%", height: "100%", border: "none", background: "var(--bg)" }}
            title={t("i18n.htmlPreview")}
          />
        ) : isMarkdown && effectiveDisplayMode === "preview" ? (
          <MarkdownPreview filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} content={viewerContent} onOpenFile={onOpenFile} />
        ) : isDelimitedTable && effectiveDisplayMode === "preview" ? (
          <DelimitedTable
            content={viewerContent}
            filePath={filePath}
            complete={!data?.truncated}
            scrollRef={contentRef}
          />
        ) : isBinary ? (
          // Decoded bytes are noise; opening a file never downloads it on its own (#1401).
          <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, padding: 24, color: "var(--text-muted)", fontSize: 13, textAlign: "center" }}>
            <span>{t("files.binaryNoPreview")}</span>
            <a
              href={fileUrl(filePath, "download", sourceSessionId)}
              download={getFileName(filePath)}
              className="file-viewer-mode-button"
              style={{ display: "inline-flex", alignItems: "center", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text)", textDecoration: "none" }}
            >
              {t("files.download")}
            </a>
          </div>
        ) : useLightweightSource ? (
          <div
            className="file-source-view is-lightweight"
            style={{
              width: wrapLines ? "100%" : "max-content",
              minWidth: "100%",
              minHeight: "100%",
              background: "var(--bg)",
              ...FILE_CODE_STYLE,
            }}
          >
            {lightweightSourceLines}
          </div>
        ) : (
          highlightedSource
        )}
      </div>
    </div>
  );
}
