import { useEffect, useState, type ReactNode } from "react";
import { CodemodeCallList } from "@/components/CodemodeToolView";
import { useToolCallCard, type ToolCallCardController } from "@/hooks/message-view/useToolCallCard";
import { useI18n } from "@/hooks/useI18n";
import { formatToolDuration, TOOL_DURATION_MIN_MS } from "@/lib/transcript/message-view";
import { toolClockMs, type ToolClock } from "@/lib/tools/tool-clock";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";
import { SplitFilesView } from "./PatchDiff";
import { ImageUnsupportedNotice, PairedDiffResult, PairedResult, ResultImages, ToolInput } from "./ToolCallParts";

const RESULT_BORDER = "1px solid rgba(34,197,94,0.15)";

/**
 * A tool call and its result as one card: a header naming the tool and what it was called with,
 * and, open, its input, the calls a script made, a diff and the result.
 * `resultFooter` is drawn under the result, so only while the card is expanded: what it offers
 * acts on the result the reader is looking at. `notRun`: the message ended aborted or in an
 * error, so pi ran none of its calls and no result will come.
 */
export function ToolCallBlock({ block, result, notRun, duration, clock, onOpenSubagent, resultFooter }: {
  block: ToolCallContent;
  result?: ToolResultMessage;
  notRun?: boolean;
  duration?: number;
  clock?: ToolClock;
  onOpenSubagent?: (sessionId: string, label: string) => void;
  resultFooter?: ReactNode;
}) {
  const controller = useToolCallCard(block, result, notRun);
  const { card, expanded, editPreview } = controller;
  const { isError, patchFiles } = card;

  return (
    <div
      className="pw-tool"
      data-tool-error={isError ? "" : undefined}
      data-expanded={expanded ? "" : undefined}
      style={{
        borderRadius: 7,
        overflow: "hidden",
        fontSize: 12,
        border: isError ? "1px solid rgba(248,113,113,0.45)" : "1px solid rgba(34,197,94,0.25)",
        background: isError ? "rgba(248,113,113,0.05)" : "rgba(34,197,94,0.04)",
      }}
    >
      <ToolCallHeader block={block} controller={controller} duration={duration} clock={clock} onOpenSubagent={onOpenSubagent} />

      {/* Input args (only when no richer view exists); a codemode script in place of its JSON */}
      {controller.showsInput && (
        <ToolInput fields={controller.toolFields} text={card.codemode ? card.codemode.code.replace(/\r/g, "").trimEnd() : card.inputText} isError={isError} />
      )}

      {expanded && card.codemode && (
        <CodemodeCallList calls={card.codemode.calls} omitted={card.codemode.omitted} isError={isError} />
      )}

      {/* Result images: always visible, independent of the collapsed details */}
      {card.resultImages.length > 0 && <ResultImages images={card.resultImages} isError={isError} />}

      {/* The model saw a placeholder for the image above: shown collapsed too, as pi's TUI does */}
      {card.imageUnsupportedBy && <ImageUnsupportedNotice model={card.imageUnsupportedBy} />}

      {/* A pending edit's diff, from its arguments */}
      {editPreview && (
        <div style={{ borderTop: RESULT_BORDER, background: "var(--bg)" }}>
          <SplitFilesView files={editPreview} />
        </div>
      )}

      {expanded && patchFiles && (
        <div style={{ borderTop: RESULT_BORDER, background: "var(--bg)" }}>
          <SplitFilesView files={patchFiles} />
        </div>
      )}

      {expanded && result && <ToolResult controller={controller} />}
      {expanded && result && resultFooter}
    </div>
  );
}

/** The card's header: the tool, a summary of its input, a script's call count, its time. */
function ToolCallHeader({ block, controller, duration, clock, onOpenSubagent }: {
  block: ToolCallContent;
  controller: ToolCallCardController;
  duration?: number;
  clock?: ToolClock;
  onOpenSubagent?: (sessionId: string, label: string) => void;
}) {
  const { t } = useI18n();
  const { card, expanded } = controller;
  const { mcpLabel, subagent } = card;
  return (
    <div style={{ display: "flex", alignItems: "stretch", minWidth: 0 }}>
      <button
        className="pw-tool-head"
        onClick={controller.toggleExpanded}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 7,
          flex: 1,
          minWidth: 0,
          padding: "6px 10px",
          background: "none",
          border: "none",
          color: "var(--text-muted)",
          cursor: "pointer",
          fontSize: 12,
          textAlign: "left",
        }}
      >
        <span
          title={mcpLabel ? block.toolName : undefined}
          className="pw-tool-name"
          style={{ color: card.isError ? "var(--danger)" : "var(--success)", fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 11, flexShrink: 0 }}
        >
          {mcpLabel ? (
            <>
              <span style={{ fontWeight: 500, opacity: 0.75 }}>{mcpLabel.server}/</span>
              {mcpLabel.tool}
            </>
          ) : block.toolName}
        </span>
        <span className="pw-tool-arg" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
          {controller.preview ?? t("chat.generatingToolInput")}
        </span>
        {card.codemodeCallCount > 0 && (
          <HeaderTime>
            {card.codemodeCallCount === 1 ? t("codemode.callCountOne") : t("codemode.callCount", { count: card.codemodeCallCount })}
          </HeaderTime>
        )}
        {duration !== undefined ? (
          <HeaderTime>{formatToolDuration(duration)}</HeaderTime>
        ) : clock && (
          // Keyed by the start: a reconnect's replayed start gives a new one, and a stale tick would count from it.
          <ToolClockTime key={"startedAt" in clock ? clock.startedAt : "ended"} clock={clock} />
        )}
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-dim)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
          <polyline points="2 3.5 5 6.5 8 3.5" />
        </svg>
      </button>
      {subagent && onOpenSubagent && (
        <button
          type="button"
          onClick={() => onOpenSubagent(subagent.sessionId, subagent.label)}
          title={t("subagent.openTab")}
          aria-label={t("subagent.openTab")}
          style={{ width: 32, display: "grid", placeItems: "center", border: "none", borderLeft: "1px solid var(--border)", background: "none", color: "var(--text-muted)", cursor: "pointer", flexShrink: 0 }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" /></svg>
        </button>
      )}
    </div>
  );
}

function HeaderTime({ children }: { children: ReactNode }) {
  return <span style={{ fontSize: 11, color: "var(--text-dim)", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>{children}</span>;
}

/**
 * A card's time before its result message: the run so far, redrawn each second as pi's TUI
 * redraws its `Elapsed`, then pi's measured time once the call ends. Its own state, so a tick
 * re-renders only this span.
 */
function ToolClockTime({ clock }: { clock: ToolClock }) {
  const running = "startedAt" in clock;
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const ms = toolClockMs(clock, now);
  if (ms < TOOL_DURATION_MIN_MS) return null;
  return <HeaderTime>{formatToolDuration(ms)}</HeaderTime>;
}

/**
 * The open card's result: a failed patch's message under its files, a result's diff, or its text
 * (none for a result that is only images, or a script still running).
 */
function ToolResult({ controller }: { controller: ToolCallCardController }) {
  const { resultText, resultIsEmpty, isError, patchFiles, resultDiff, resultImages, codemodeRunning } = controller.card;
  const text = <PairedResult text={resultText ?? ""} isEmpty={resultIsEmpty} isError={isError} />;
  if (patchFiles) return isError ? text : null;
  if (codemodeRunning) return null;
  if (resultDiff) return <PairedDiffResult diff={resultDiff} />;
  return !resultIsEmpty || resultImages.length === 0 ? text : null;
}
