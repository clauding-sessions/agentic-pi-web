// The Source view's look: the code font, the line-number gutter (pinned while it scrolls sideways in short views),
// the dark theme, and the renderer that marks a link's lines in the highlighted source.

import { type CSSProperties } from "react";
import type { SyntaxHighlighterProps } from "react-syntax-highlighter";
import renderSyntaxNode from "react-syntax-highlighter/dist/esm/create-element";
import { vscDarkPlus } from "react-syntax-highlighter/dist/cjs/styles/prism";
import { type FileLineRange } from "@/lib/markdown/file-links";
import { sourceLineClassName } from "@/lib/file-viewer/source-lines";

export const SOURCE_HIGHLIGHT_MAX_LINES = 1_000;

export const FILE_CODE_STYLE: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontWeight: "var(--font-mono-weight)",
  fontSize: 13,
  lineHeight: 1.6,
};

// Prism's light theme colors <pre> with backgroundColor, its dark theme with
// the background shorthand. The source view sets backgroundColor itself and the
// dark theme's shorthand is dropped, as CodeBlock does: a theme switch then never
// makes React remove one beside the other (it warned, and the view lost its
// background).
export const fileViewerDarkTheme = {
  ...vscDarkPlus,
  'pre[class*="language-"]': {
    ...vscDarkPlus['pre[class*="language-"]'],
  },
};

delete fileViewerDarkTheme['pre[class*="language-"]'].background;

// `lineHeight` is FILE_CODE_STYLE's 13px * 1.6, so both columns share one line
// box; a code-font change must move it with fontSize.
export const FILE_LINE_NUMBER_STYLE: CSSProperties = {
  width: 48,
  minWidth: 48,
  padding: "0 10px",
  textAlign: "right",
  color: "var(--text-dim)",
  background: "var(--bg-panel)",
  borderRight: "1px solid var(--border)",
  fontFamily: "var(--font-mono)",
  fontWeight: "var(--font-mono-weight)",
  fontSize: 11,
  fontStyle: "normal",
  fontVariantNumeric: "tabular-nums",
  lineHeight: "20.8px",
  userSelect: "none",
  flexShrink: 0,
  verticalAlign: "top",
};

// The gutter stays put while a wide line scrolls sideways: `position: sticky`
// against the viewer's own scrolling box (`.file-viewer-content`; the
// highlighted <pre> sets `overflow: visible`, so it is the nearest scroller in
// every view). It has room to travel because every row spans the widest line
// (the <pre> or wrapper is `width: max-content` and a row is `min-width:
// 100%`), so no line's number scrolls away behind its text.
// The browser repositions every sticky number on each scroll, vertical too, so
// only views of at most SOURCE_HIGHLIGHT_MAX_LINES rows pin it: the highlighted
// Source view and a diff that short. Pinned, a 24,000-line log in the plain
// fallback scrolled with 50-67 ms frames; it and longer diffs keep the plain
// gutter.
export const FILE_PINNED_LINE_NUMBER_STYLE: CSSProperties = {
  ...FILE_LINE_NUMBER_STYLE,
  position: "sticky",
  left: 0,
  zIndex: 1,
};

type SourceCodeRendererProps = Parameters<NonNullable<SyntaxHighlighterProps["renderer"]>>[0] & {
  wrapLines: boolean;
  targetLines?: FileLineRange;
};

export function SourceCodeRenderer({ rows, stylesheet, useInlineStyles, wrapLines, targetLines }: SourceCodeRendererProps) {
  return rows.map((row, lineIndex) => {
    const children = row.children ?? [];
    const firstChildClasses = children[0]?.properties?.className;
    const hasLineNumber = Array.isArray(firstChildClasses)
      && firstChildClasses.includes("react-syntax-highlighter-line-number");
    const lineNumberNode = hasLineNumber ? children[0] : null;
    const contentNodes = hasLineNumber ? children.slice(1) : children;

    return (
      <span
        className={sourceLineClassName(lineIndex + 1, targetLines)}
        data-line-number={lineIndex + 1}
        key={`source-line-${lineIndex}`}
        style={{ display: "flex", minWidth: "100%" }}
      >
        {lineNumberNode && renderSyntaxNode({
          node: lineNumberNode,
          stylesheet,
          useInlineStyles,
          key: `source-line-number-${lineIndex}`,
        })}
        <span
          className="file-source-line-content"
          style={{
            flex: "1 1 auto",
            minWidth: 0,
            overflowWrap: wrapLines ? "anywhere" : "normal",
            whiteSpace: wrapLines ? "pre-wrap" : "pre",
          }}
        >
          {contentNodes.map((node, tokenIndex) => renderSyntaxNode({
            node,
            stylesheet,
            useInlineStyles,
            key: `source-token-${lineIndex}-${tokenIndex}`,
          }))}
        </span>
      </span>
    );
  });
}
