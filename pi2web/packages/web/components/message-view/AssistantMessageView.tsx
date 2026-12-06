import { useMemo, useState } from "react";
import { stripAnsi } from "@pi2web/shared/ansi";
import { TurnWrittenFiles } from "@/components/TurnWrittenFiles";
import { useAnswerStreamStats } from "@/hooks/message-view/useAnswerStreamStats";
import { useCopyFeedback } from "@/hooks/useCopyFeedback";
import { useI18n } from "@/hooks/useI18n";
import type { FileLinkTarget } from "@/lib/markdown/file-links";
import { getAssistantErrorMessage, hasAssistantAnswer, isAssistantAborted, isAssistantTruncated, isEmptyThinkingBlock } from "@/lib/transcript/message-display";
import { assistantStats, formatTime, getModelDisplayName, thinkingSecondsFromFile, toolCallDurations } from "@/lib/transcript/message-view";
import type { ToolClocks } from "@/lib/tools/tool-clock";
import { formatTurnDuration } from "@/lib/transcript/turn-duration";
import type { WrittenFile } from "@/lib/transcript/turn-written-files";
import type { AssistantContentBlock, AssistantMessage, TextContent, ThinkingContent, ToolCallContent, ToolResultMessage } from "@/lib/types";
import { ProviderErrorAlert, TruncationAlert } from "./AnswerAlerts";
import { AssistantMessageHeader } from "./AssistantMessageHeader";
import { CopyMessageButton } from "./MessageActionButton";
import { SafeMarkdownBody } from "./SafeMarkdownBody";
import { ThinkingBlock } from "./ThinkingBlock";
import { ToolCallBlock } from "./ToolCallBlock";
import { UsageStats } from "./UsageStats";

type OpenFile = (filePath: string, target?: FileLinkTarget) => void;
type OpenSubagent = (sessionId: string, label: string) => void;

export function AssistantMessageView({
  message,
  isStreaming,
  toolResults,
  toolClocks,
  modelNames,
  cwd,
  onOpenFile,
  onOpenSubagent,
  showTimestamp,
  prevTimestamp,
  sessionId,
  entryId,
  searchBlock,
  writtenFiles,
  turnDurationMs,
  onCompact,
  isCompacting,
  compactError,
}: {
  message: AssistantMessage;
  isStreaming?: boolean;
  toolResults?: Map<string, ToolResultMessage>;
  toolClocks?: ToolClocks;
  modelNames?: Record<string, string>;
  cwd?: string;
  onOpenFile?: OpenFile;
  onOpenSubagent?: OpenSubagent;
  showTimestamp?: boolean;
  prevTimestamp?: number;
  sessionId?: string;
  entryId?: string;
  searchBlock?: AssistantContentBlock;
  writtenFiles?: WrittenFile[];
  turnDurationMs?: number;
  onCompact?: () => void;
  isCompacting?: boolean;
  compactError?: string | null;
}) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const { copied, copy } = useCopyFeedback();
  const blockItems = useMemo(() => (message.content ?? [])
    .map((block, originalIndex) => ({ block, originalIndex }))
    .filter(({ block }) => !isEmptyThinkingBlock(block, { isStreaming })), [message.content, isStreaming]);
  const stream = useAnswerStreamStats(message, blockItems, isStreaming);
  const thinkingSeconds = thinkingSecondsFromFile(message, prevTimestamp);
  const durations = useMemo(() => toolCallDurations(toolResults, message.timestamp), [toolResults, message.timestamp]);

  const providerError = getAssistantErrorMessage(message, { isStreaming });
  const aborted = isAssistantAborted(message, { isStreaming });
  const truncated = isAssistantTruncated(message, { isStreaming });
  const hasBlocks = blockItems.length > 0;
  if (!hasBlocks && !isStreaming && !providerError && !truncated && !aborted) return null;

  const time = showTimestamp ? formatTime(message.timestamp) : null;
  const textContent = blockItems
    .flatMap(({ block }) => (block.type === "text" ? [(block as TextContent).text] : []))
    .join("\n");
  const turnTime = turnDurationMs === undefined ? null : formatTurnDuration(turnDurationMs);
  const stats = assistantStats(
    message.usage,
    aborted ? { label: t("chat.operationAborted") } : null,
    turnTime === null ? null : { label: t("chat.turnDuration", { time: turnTime }), time: turnTime },
  );

  return (
    <div
      data-message-role="assistant"
      data-entry-id={entryId}
      style={{ marginBottom: 16 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <AssistantMessageHeader
        modelName={message.provider ? getModelDisplayName(message.provider, message.model, modelNames) : undefined}
        estimatedTokens={stream.estimatedTokens}
        tps={stream.tps}
      />

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {/* Not keyed by the entry id: a message of this run gets one when the file is
            read again, and its blocks keep their state across that read (#1184). */}
        {blockItems.map(({ block, originalIndex }) => (
          <BlockView key={originalIndex} block={block} searchTarget={block === searchBlock} toolResults={toolResults} toolsNotRun={aborted || providerError !== null} isStreaming={isStreaming} seconds={stream.blockSeconds.get(originalIndex) ?? (block.type === "thinking" ? thinkingSeconds : undefined)} toolCallDurations={durations} toolClocks={toolClocks} cwd={cwd} onOpenFile={onOpenFile} onOpenSubagent={onOpenSubagent} sessionId={sessionId} entryId={entryId} blockIndex={originalIndex} />
        ))}
      </div>

      {providerError && <ProviderErrorAlert message={providerError} spaced={hasBlocks} />}
      {truncated && (
        <TruncationAlert
          unanswered={!hasAssistantAnswer(message)}
          spaced={hasBlocks || providerError !== null}
          onCompact={onCompact}
          isCompacting={isCompacting}
          compactError={compactError}
        />
      )}

      {writtenFiles && writtenFiles.length > 0 && (
        <TurnWrittenFiles files={writtenFiles} onOpenFile={onOpenFile} />
      )}

      <div className="pw-msg-meta" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
        {stats.length > 0 && !isStreaming && <UsageStats stats={stats} />}
        {textContent && !isStreaming && (
          <CopyMessageButton copied={copied} onCopy={() => copy(stripAnsi(textContent))} visible={hovered} />
        )}
        {time && !isStreaming && (
          <span style={{ fontSize: 10, color: "var(--text-dim)", marginLeft: "auto", whiteSpace: "nowrap" }}>{time}</span>
        )}
      </div>
    </div>
  );
}

/** One block of an answer: its text, its thinking, or a tool call with its result. */
function BlockView({ block, searchTarget, toolResults, toolsNotRun, isStreaming, seconds, toolCallDurations, toolClocks, cwd, onOpenFile, onOpenSubagent, sessionId, entryId, blockIndex }: {
  block: AssistantContentBlock;
  searchTarget?: boolean;
  toolResults?: Map<string, ToolResultMessage>;
  toolsNotRun?: boolean;
  isStreaming?: boolean;
  /** A thinking block's time in seconds. */
  seconds?: number;
  toolCallDurations?: Map<string, number>;
  toolClocks?: ToolClocks;
  cwd?: string;
  onOpenFile?: OpenFile;
  onOpenSubagent?: OpenSubagent;
  sessionId?: string;
  entryId?: string;
  blockIndex: number;
}) {
  if (block.type === "text") {
    // pi's TUI hands the text to the terminal, which draws a model's escape sequences as styling;
    // a browser would show them as raw "[38;5;5m" (#1753).
    return (
      <div data-message-text data-search-target={searchTarget || undefined}>
        <SafeMarkdownBody isStreaming={isStreaming} cwd={cwd} onOpenFile={onOpenFile}>{stripAnsi((block as TextContent).text)}</SafeMarkdownBody>
      </div>
    );
  }
  if (block.type === "thinking") {
    return <ThinkingBlock block={block as ThinkingContent} duration={seconds} sessionId={sessionId} entryId={entryId} blockIndex={blockIndex} />;
  }
  if (block.type === "toolCall") {
    const call = block as ToolCallContent;
    return <ToolCallBlock block={call} result={toolResults?.get(call.toolCallId)} notRun={toolsNotRun} duration={toolCallDurations?.get(call.toolCallId)} clock={toolClocks?.get(call.toolCallId)} onOpenSubagent={onOpenSubagent} />;
  }
  return null;
}
