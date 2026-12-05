import type { CSSProperties } from "react";
import { useBashFullOutput, type BashFullOutput } from "@/hooks/message-view/useBashFullOutput";
import { useI18n } from "@/hooks/useI18n";
import type { BashExecutionMessage, ToolCallContent, ToolResultMessage } from "@/lib/types";
import { ToolCallBlock } from "./ToolCallBlock";

const LINK_STYLE: CSSProperties = { color: "var(--accent)", fontSize: 11, textDecoration: "underline" };

/**
 * A command the user ran (`!` in the composer), drawn as the agent's bash tool card is: same
 * header, collapse behaviour and result pane, from an equivalent call and result.
 */
export function BashExecutionView({ message, sessionId }: { message: BashExecutionMessage; sessionId?: string }) {
  const fullOutput = useBashFullOutput(message, sessionId);
  const isPending = !message.output && message.exitCode === undefined && !message.cancelled;
  const isError = message.cancelled || (message.exitCode !== undefined && message.exitCode !== 0);
  const displayOutput = fullOutput.output ?? message.output;

  const toolName = message.excludeFromContext ? "bash (local)" : "bash";
  const block: ToolCallContent = {
    type: "toolCall",
    toolCallId: `bash-${message.timestamp ?? ""}`,
    toolName,
    input: { command: message.command },
  };
  const result: ToolResultMessage | undefined = isPending
    ? undefined
    : {
        role: "toolResult",
        toolCallId: block.toolCallId,
        toolName,
        content: displayOutput ? [{ type: "text", text: displayOutput }] : [],
        isError,
        timestamp: message.timestamp,
      };

  // No top margin: transcript rows keep their margins inside (useSkipOffscreenRows),
  // so the row above already ends in its gap.
  return (
    <div style={{ marginBottom: 6 }}>
      <ToolCallBlock
        block={block}
        result={result}
        resultFooter={message.truncated ? <TruncationNote message={message} fullOutput={fullOutput} isError={isError} /> : null}
      />
    </div>
  );
}

/**
 * pi keeps the end of a long output (2000 lines or 50KB) and writes all of it to a temp file. The
 * card's result is that end, so the line under it says so and offers the rest, or says why pi
 * could not save it, as pi's `bashTruncationNote()`. It sits inside the expanded card: loading the
 * file changes the text right above it.
 */
function TruncationNote({ message, fullOutput, isError }: {
  message: BashExecutionMessage;
  fullOutput: BashFullOutput;
  isError: boolean;
}) {
  const { t } = useI18n();
  const shown = fullOutput.output !== null;
  const note = fullOutput.error
    ?? (shown ? t("chat.fullOutputShown")
      : !fullOutput.url && message.fullOutputError ? t("chat.fullOutputNotSaved", { error: message.fullOutputError })
      : t("chat.outputTruncated"));
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "baseline",
        gap: "2px 10px",
        padding: "5px 10px",
        fontSize: 11,
        color: "var(--text-dim)",
        borderTop: `1px solid ${isError ? "rgba(248,113,113,0.3)" : "rgba(34,197,94,0.15)"}`,
      }}
    >
      <span role="status">{note}</span>
      {fullOutput.url && !shown && (
        <button
          type="button"
          onClick={fullOutput.load}
          disabled={fullOutput.loading}
          style={{ ...LINK_STYLE, background: "none", border: "none", cursor: fullOutput.loading ? "default" : "pointer", padding: 0 }}
        >
          {fullOutput.loading ? t("chat.loadingFullOutput") : t("chat.viewFullOutput")}
        </button>
      )}
      {fullOutput.url && (
        <a href={`${fullOutput.url}&download=1`} style={LINK_STYLE}>
          {t("chat.downloadFullOutput")}
        </a>
      )}
    </div>
  );
}
