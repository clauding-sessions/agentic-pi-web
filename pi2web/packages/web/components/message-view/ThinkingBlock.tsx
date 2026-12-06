import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import { stripAnsi } from "@pi2web/shared/ansi";
import { getThinkingPreview } from "@pi2web/shared/message-display";
import { ThinkingIcon } from "@/components/ThinkingIcon";
import { useThinkingBlock } from "@/hooks/message-view/useThinkingBlock";
import { useI18n } from "@/hooks/useI18n";
import { splitThinkingPieces } from "@/lib/transcript/message-display";
import type { ThinkingContent } from "@/lib/types";

/** A thinking block: its first line while closed, all of it while open, and the time it took. */
export function ThinkingBlock({ block, duration, sessionId, entryId, blockIndex }: {
  block: ThinkingContent;
  /** Seconds. */
  duration?: number;
  sessionId?: string;
  entryId?: string;
  blockIndex: number;
}) {
  const { t } = useI18n();
  const thinking = useThinkingBlock(block, sessionId, entryId, blockIndex);
  const { expanded } = thinking;
  const preview = getThinkingPreview(block.thinking);

  return (
    <div className="pw-thinking" data-expanded={expanded ? "" : undefined} style={{
      display: "flex", alignItems: "flex-start", gap: 6, minWidth: 0,
      border: "1px solid var(--border)",
      borderRadius: 7,
      padding: "6px 10px",
      background: "var(--bg)",
      fontFamily: "var(--font-mono)",
      fontSize: "calc(11px + var(--chat-font-size-offset, 0px))",
      lineHeight: 1.5,
    }}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={`${t("i18n.thinking")}${preview ? `: ${preview}` : ""}`}
        title={t("i18n.thinking")}
        onClick={thinking.toggle}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          width: expanded ? 14 : "100%",
          flexShrink: expanded ? 0 : 1,
          minWidth: 0,
          minHeight: "1.5em",
          padding: 0,
          background: "transparent",
          border: "none",
          color: "var(--text-muted)",
          cursor: "pointer",
          font: "inherit",
          textAlign: "left",
        }}
      >
        <ThinkingIcon active={expanded} />
        {!expanded && (
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {preview ? <ReactMarkdown allowedElements={[]} unwrapDisallowed skipHtml>{preview}</ReactMarkdown> : "..."}
          </span>
        )}
      </button>
      {expanded && (
        <div
          style={{
            flex: 1,
            minWidth: 0,
            color: thinking.error ? "var(--danger)" : "var(--text-muted)",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          {thinking.loading ? t("i18n.loadingThinking") : thinking.error ?? <ThinkingText text={thinking.text} />}
        </div>
      )}
      {duration !== undefined && (
        <span style={{ flexShrink: 0, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums" }}>{duration}s</span>
      )}
    </div>
  );
}

// A model looping in its thinking can write megabytes. As one text node, every
// streamed chunk laid all of it out again (the prompt anchor reads layout after
// each commit). As pieces, only the last one changes. Thinking that fits one
// piece stays one text node.
function ThinkingText({ text: rawText }: { text: string }) {
  // Escape sequences dropped, as in an answer's text (#1753).
  const text = useMemo(() => stripAnsi(rawText), [rawText]);
  const pieces = useMemo(() => splitThinkingPieces(text), [text]);
  if (pieces.length === 1) return text;
  // No memo: React already skips a div whose text is unchanged, and a memo
  // bailout keeps the old props, each a slice pinning the whole thinking of
  // its chunk (995 MB retained streaming 2M Chinese characters).
  return pieces.map((piece, index) => <div key={index}>{piece.text}</div>);
}
