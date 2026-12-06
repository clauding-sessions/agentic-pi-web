// The Diff view: a file's patch against HEAD in one column or two (old beside new), highlighted line by line,
// unchanged stretches folded around each change.

import { memo } from "react";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light";
import { vs } from "react-syntax-highlighter/dist/cjs/styles/prism";
import { diffGapLabel, type SplitDiffCell, type SplitDiffCellType } from "@/lib/tools/patch";
import { useI18n } from "@/hooks/useI18n";
import { collapseDiff, type DiffLine, diffLines, type DiffRow, diffRows } from "@/lib/file-viewer/diff";
import { FILE_CODE_STYLE, FILE_LINE_NUMBER_STYLE, FILE_PINNED_LINE_NUMBER_STYLE, fileViewerDarkTheme, SOURCE_HIGHLIGHT_MAX_LINES } from "./SourceCode";
import { type DiffLayout } from "@/hooks/file-viewer/useDiffLayout";

// Renders one diff line's text through the same Prism pipeline the source view
// uses. The red/green row background, gutter and +/- marker are drawn by the
// row itself; this only colors the code tokens, with no <pre> wrapper so the
// inline flow layout stays intact. The theme's <pre> rules (vs draws a border,
// both set `white-space: pre` and their own font) would land on the wrapper
// span: they are reset so the row keeps its 20.8px line box. The code span's
// `white-space` is the highlighter's own (`wrapLongLines`), so the wrap toggle
// reaches it as a prop. Memoized: a render of the view for any other reason
// reuses each line's tokens instead of running Prism on every line again.
const DiffLineCode = memo(function DiffLineCode({
  text,
  language,
  prismReady,
  isDark,
  wrapLines,
}: {
  text: string;
  language: string;
  prismReady: boolean;
  isDark: boolean;
  wrapLines: boolean;
}) {
  if (!prismReady || language === "text" || !text) {
    return <>{text || "\u00a0"}</>;
  }
  return (
    <SyntaxHighlighter
      language={language}
      style={isDark ? fileViewerDarkTheme : vs}
      showLineNumbers={false}
      wrapLongLines={wrapLines}
      PreTag="span"
      CodeTag="span"
      customStyle={{
        margin: 0,
        padding: 0,
        border: 0,
        backgroundColor: "transparent",
        display: "inline",
        overflow: "visible",
        fontFamily: "inherit",
        fontSize: "inherit",
        lineHeight: "inherit",
        whiteSpace: "inherit",
        overflowWrap: "inherit",
      }}
      codeTagProps={{
        style: {
          fontFamily: "var(--font-mono)",
          fontWeight: "var(--font-mono-weight)",
        },
      }}
    >
      {text}
    </SyntaxHighlighter>
  );
});

const DIFF_ADDED_BACKGROUND = "rgba(0,200,80,0.12)";

const DIFF_REMOVED_BACKGROUND = "rgba(240,60,60,0.14)";

function diffChangeBackground(type: SplitDiffCellType): string {
  return type === "added"
    ? DIFF_ADDED_BACKGROUND
    : type === "removed"
    ? DIFF_REMOVED_BACKGROUND
    : type === "empty"
    ? "var(--bg-subtle)"
    : "transparent";
}

function diffChangeBorder(type: SplitDiffCellType): string {
  return type === "added"
    ? "3px solid #4ade80"
    : type === "removed"
    ? "3px solid #f87171"
    : "3px solid transparent";
}

function DiffGapMarker({ count }: { count: number | null }) {
  const { t } = useI18n();
  return (
    <div
      style={{
        gridColumn: "1 / -1",
        padding: "2px 16px",
        color: "var(--text-dim)",
        background: "var(--bg-panel)",
        fontSize: 11,
        borderTop: "1px solid var(--border)",
        borderBottom: "1px solid var(--border)",
      }}
    >
      {count === null ? "⋯" : `⋯ ${diffGapLabel(count, t)}`}
    </div>
  );
}

function DiffView({
  patch,
  wrapLines,
  language = "text",
  prismReady = false,
  isDark = false,
  layout = "stacked",
}: {
  patch: string;
  wrapLines: boolean;
  language?: string;
  prismReady?: boolean;
  isDark?: boolean;
  layout?: DiffLayout;
}) {
  const { t } = useI18n();
  if (layout === "split") {
    return <SplitDiffView patch={patch} language={language} prismReady={prismReady} isDark={isDark} />;
  }
  const diff = diffLines(patch);

  const isChange = (l: DiffLine) => l.type === "added" || l.type === "removed";
  const hasChanges = diff.some((l) => l.type !== "gap" && isChange(l));
  if (!hasChanges) {
    return (
      <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        {t("i18n.noChanges")}
      </div>
    );
  }

  const { segments, shown } = collapseDiff(diff, isChange);
  const lineNumberStyle = shown <= SOURCE_HIGHLIGHT_MAX_LINES
    ? FILE_PINNED_LINE_NUMBER_STYLE
    : FILE_LINE_NUMBER_STYLE;
  // Highlight code tokens on every visible line once Prism languages are loaded,
  // but fall back to plain text for oversized diffs (same ceiling as the source
  // view, where react-syntax-highlighter is replaced by a row renderer).
  const highlight = language !== "text" && prismReady && shown <= SOURCE_HIGHLIGHT_MAX_LINES;

  return (
    <div
      className="file-diff-view"
      style={{
        width: wrapLines ? "100%" : "max-content",
        minWidth: "100%",
        ...FILE_CODE_STYLE,
      }}
    >
      {segments.map((seg, si) => {
        if (seg.hidden) return <DiffGapMarker key={si} count={seg.count} />;
        const lines = seg.items.map((line, li) => {
          const prefix =
            line.type === "added" ? "+" : line.type === "removed" ? "-" : " ";
          const prefixColor =
            line.type === "added" ? "var(--success)" : line.type === "removed" ? "var(--danger)" : "var(--text-dim)";

          return (
            <div
              key={li}
              className="file-diff-line"
              style={{
                display: "flex",
                minWidth: "100%",
                background: diffChangeBackground(line.type),
                borderLeft: diffChangeBorder(line.type),
              }}
            >
              <span
                style={lineNumberStyle}
              >
                {line.type === "removed" ? line.oldLineNo : line.newLineNo}
              </span>
              <span
                style={{
                  minWidth: 16,
                  padding: "0 6px",
                  color: prefixColor,
                  userSelect: "none",
                  flexShrink: 0,
                  fontWeight: 600,
                }}
              >
                {prefix}
              </span>
              <span
                className="file-diff-line-content"
                style={{
                  flexShrink: wrapLines ? 1 : 0,
                  minWidth: 0,
                  padding: "0 8px 0 0",
                  whiteSpace: wrapLines ? "pre-wrap" : "pre",
                  overflowWrap: wrapLines ? "anywhere" : "normal",
                  color: "var(--text)",
                }}
              >
                {highlight
                  ? (
                    <DiffLineCode
                      text={line.text || ""}
                      language={language}
                      prismReady={prismReady}
                      isDark={isDark}
                      wrapLines={wrapLines}
                    />
                  )
                  : (line.text || " ")}
              </span>
            </div>
          );
        });
        return <div key={si}>{lines}</div>;
      })}
    </div>
  );
}

/**
 * The old file beside the new one, from the rows the chat's patch cards parse.
 * One grid of two equal columns, so a line keeps its neighbour on the other
 * side level with it. Its lines always wrap, as the patch cards' do: unwrapped,
 * a column must be as wide as the longest line on either side, and in a panel
 * narrower than one long line the new side sat wholly off screen.
 */
function SplitDiffView({
  patch,
  language,
  prismReady,
  isDark,
}: {
  patch: string;
  language: string;
  prismReady: boolean;
  isDark: boolean;
}) {
  const { t } = useI18n();
  const rows = diffRows(patch);
  const isChange = (row: DiffRow) => row.left.type !== "context" || row.right.type !== "context";
  if (!rows.some((row) => row.type !== "gap" && isChange(row))) {
    return (
      <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        {t("i18n.noChanges")}
      </div>
    );
  }

  const { segments, shown } = collapseDiff(rows, isChange);
  // Each row is two highlighted lines: the same budget of lines as one column.
  const highlight = language !== "text" && prismReady && shown * 2 <= SOURCE_HIGHLIGHT_MAX_LINES;
  const cell = (cell: SplitDiffCell, side: "left" | "right", key: string) => (
    <div
      key={key}
      className="file-diff-line"
      style={{
        display: "flex",
        minWidth: 0,
        background: diffChangeBackground(cell.type),
        borderLeft: diffChangeBorder(cell.type),
        borderRight: side === "left" ? "1px solid var(--border)" : undefined,
      }}
    >
      <span style={FILE_LINE_NUMBER_STYLE}>{cell.lineNo ?? ""}</span>
      <span
        style={{
          minWidth: 16,
          padding: "0 6px",
          color: cell.type === "added" ? "var(--success)" : cell.type === "removed" ? "var(--danger)" : "var(--text-dim)",
          userSelect: "none",
          flexShrink: 0,
          fontWeight: 600,
        }}
      >
        {cell.type === "added" ? "+" : cell.type === "removed" ? "-" : " "}
      </span>
      <span
        className="file-diff-line-content"
        style={{
          flex: "1 1 auto",
          minWidth: 0,
          padding: "0 8px 0 0",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          color: "var(--text)",
        }}
      >
        {highlight && cell.type !== "empty"
          ? <DiffLineCode text={cell.text} language={language} prismReady={prismReady} isDark={isDark} wrapLines />
          : (cell.text || " ")}
      </span>
    </div>
  );

  return (
    <div
      className="file-diff-view is-split"
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
        ...FILE_CODE_STYLE,
      }}
    >
      {segments.flatMap((seg, si) => seg.hidden
        ? [<DiffGapMarker key={si} count={seg.count} />]
        : seg.items.flatMap((row, ri) => [
          cell(row.left, "left", `${si}-${ri}-left`),
          cell(row.right, "right", `${si}-${ri}-right`),
        ]))}
    </div>
  );
}

// Only primitive props: the viewer re-renders for reasons of its own (the
// sidebar toggled, a watch reconnecting), which must not tokenize up to
// SOURCE_HIGHLIGHT_MAX_LINES lines again.
export const MemoizedDiffView = memo(DiffView);
