// The chat's transcript: the rows lib/transcript/transcript-layout.ts lays out, the newest `visibleCount` of
// them, under a "load earlier" sentinel while older rows or pages remain. Each row that starts a
// turn or holds an assistant message carries the minimap's ref.
import { Fragment, useMemo, type ReactNode, type RefObject } from "react";
import type { AgentSessionController } from "@/hooks/useAgentSession";
import { useI18n } from "@/hooks/useI18n";
import { getVisibleRenderWindow } from "@/lib/transcript/chat-lazy-load";
import type { FileLinkTarget } from "@/lib/markdown/file-links";
import { layoutTranscript, lastUserIndex, showsTimestamp, turnRefIndices, type MessageRowOptions, type TranscriptRow } from "@/lib/transcript/transcript-layout";
import type { FinalAnswerViews } from "@/lib/transcript/turn-views";
import type { AgentMessage, AssistantContentBlock, AssistantMessage, SessionInfo, ToolResultMessage, UserMessage } from "@/lib/types";
import { isHiddenCustomMessage, hasTurnRef } from "@pi2web/shared/message-display";
import { SIDE_BOUNDARY_MESSAGE_TYPE } from "@pi2web/shared/side-chat";
import { getTranscriptNotices } from "@pi2web/shared/transcript-notices";
import { MessageView } from "../MessageView";
import { TranscriptNoticeLines } from "../TranscriptNotices";
import { WorkflowOrigin } from "../workflows/WorkflowOrigin"; // [agentic-fork]
import { ProcessDetailsGroup } from "./ProcessDetailsGroup";

interface Props {
  agent: AgentSessionController;
  session: SessionInfo | null;
  isStreaming: boolean;
  turnAnchors: boolean[];
  toolResults: Map<string, ToolResultMessage>;
  cwd: string | undefined;
  /** The search hit being scrolled to. */
  search: { entryId: string; block?: AssistantContentBlock } | null;
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  visibleCount: number;
  setSentinel: (element: HTMLDivElement | null) => void;
  /** The rows' container (useSkipOffscreenRows). */
  attachRows: (element: HTMLElement | null) => void;
  onFork: (entryId: string, message: UserMessage) => void;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  onOpenSubagent?: (sessionId: string, label: string) => void;
}

export function Transcript({ agent, session, isStreaming, turnAnchors, toolResults, cwd, search, messageRefs, visibleCount, setSentinel, attachRows, onFork, onOpenFile, onOpenSubagent }: Props) {
  const { t } = useI18n();
  const { messages, entryIds, messageKeys, liveUserEntryIds, bashRunning, isNew, lastUserMsgRef } = agent;
  const sessionBusy = agent.agentRunning || bashRunning;
  // Keeps the copies a grouped turn passes MessageView stable, so its memo holds.
  const finalAnswerViews = useMemo(() => new WeakMap<AssistantMessage, FinalAnswerViews>(), []);

  const lastUser = lastUserIndex(messages);
  const refIndexByMessage = turnRefIndices(messages, turnAnchors);
  const rows = layoutTranscript({
    messages, turnAnchors, entryIds, live: sessionBusy || isStreaming, isStreaming, refIndexByMessage, search, finalAnswerViews, toolResults, cwd,
  });

  const attachRef = (index: number, refIndex: number) => (element: HTMLDivElement | null) => {
    messageRefs.current[refIndex] = element;
    if (index === lastUser) (lastUserMsgRef as { current: HTMLDivElement | null }).current = element;
  };

  const renderMessage = (index: number, options: MessageRowOptions): ReactNode => {
    const message: AgentMessage = options.messageOverride ?? messages[index];
    if (message.role === "custom" && message.customType === SIDE_BOUNDARY_MESSAGE_TYPE) return <SideChatDivider key="side-chat-divider" />;
    if (isHiddenCustomMessage(message)) return null;
    // pi's notices.* (#1265): read from the stored message, not a turn view's copy.
    const notices = options.withNotices === false ? [] : getTranscriptNotices(messages[index]);
    const refIndex = hasTurnRef(message, turnAnchors[index]) ? refIndexByMessage.get(index) : undefined;
    const keyPrefix = options.keyPrefix ?? "message";
    // Not the entry id alone: a message sent or streamed in this run gets its id only when the
    // file is read again (#1184).
    const messageKey = messageKeys[index];
    // A prompt sent during the run: its entry id, for New session only (#1746).
    const liveEntryId = entryIds[index] === undefined ? liveUserEntryIds.get(messages[index]) : undefined;
    const view = (
      <MessageView
        key={`${keyPrefix}-view-${messageKey}`}
        message={message}
        toolResults={toolResults}
        toolClocks={agent.toolClocks}
        modelNames={agent.modelNames}
        cwd={cwd}
        onOpenFile={onOpenFile}
        onOpenSubagent={onOpenSubagent}
        entryId={entryIds[index]}
        searchBlock={entryIds[index] === search?.entryId ? search?.block : undefined}
        onFork={bashRunning || isNew ? undefined : onFork}
        forkEntryId={liveEntryId}
        forking={agent.forkingEntryId === (entryIds[index] ?? liveEntryId)}
        onEditContent={sessionBusy ? undefined : agent.handleEditContent}
        onCancelEdit={agent.cancelEdit}
        isEditing={agent.editEntryId === entryIds[index]}
        showTimestamp={options.showTimestamp ?? showsTimestamp(message, index, messages, turnAnchors, isStreaming)}
        prevTimestamp={index > 0 ? (messages[index - 1] as AgentMessage & { timestamp?: number }).timestamp : undefined}
        sessionId={session?.id ?? agent.sessionIdRef.current ?? undefined}
        writtenFiles={options.writtenFiles}
        turnDurationMs={options.turnDurationMs}
        onCompact={options.recoverTruncation ? agent.handleCompact : undefined}
        isCompacting={options.recoverTruncation ? agent.isCompacting : undefined}
        compactError={options.recoverTruncation ? agent.compactError : undefined}
      />
    );
    const noticeLines = notices.length > 0 ? <TranscriptNoticeLines key={`${keyPrefix}-notices-${messageKey}`} notices={notices} /> : null;
    // One shape with or without notices, so lines arriving on a reload do not remount the view.
    if (refIndex === undefined) return <Fragment key={`${keyPrefix}-${messageKey}`}>{view}{noticeLines}</Fragment>;
    return (
      <div key={`${keyPrefix}-${messageKey}`} data-entry-id={entryIds[index]} ref={options.attachRef === false ? undefined : attachRef(index, refIndex)}>
        {view}
        {noticeLines}
      </div>
    );
  };

  const renderRow = (row: TranscriptRow): ReactNode => {
    if (row.kind === "message") return renderMessage(row.index, row.options);
    if (row.kind === "notices") return <TranscriptNoticeLines key={`process-notices-${messageKeys[row.index]}`} notices={getTranscriptNotices(messages[row.index])} />;
    const { refIndex } = row;
    return (
      <div key={`process-group-${messageKeys[row.startIndex]}`} ref={refIndex === undefined ? undefined : (element) => { messageRefs.current[refIndex] = element; }}>
        {/* Re-keyed on whether the turn has an answer: useState reads defaultExpanded only on
            mount, so a turn first rendered without an answer (expanded) would otherwise stay open
            once its answer shows up, e.g. switching between an answered and an unanswered leaf of
            the same turn. Manual toggles survive every other re-render. */}
        <ProcessDetailsGroup key={row.answered ? "answered" : "unanswered"} messageCount={row.messageCount} toolCallCount={row.toolCallCount} durationMs={row.durationMs} cost={row.cost} cacheMisses={row.cacheMisses} defaultExpanded={!row.answered} reveal={row.reveal}>
          {row.steps.map(renderRow)}
        </ProcessDetailsGroup>
      </div>
    );
  };

  const rendered = rows.map(renderRow);
  const { startIndex } = getVisibleRenderWindow(rendered.length, visibleCount);
  const hasMore = startIndex > 0 || agent.hasEarlierMessages;
  return (
    <>
      {/* [agentic-fork] Where a workflow session came from (06-pi-agent.md §10). */}
      {!hasMore && session?.relation?.kind === "workflow" && <WorkflowOrigin relation={session.relation} />}
      {hasMore && (
        <div ref={setSentinel} className="py-3 text-center text-xs text-text-muted">
          {t("chat.loadEarlier")}
        </div>
      )}
      <div ref={attachRows} className="transcript-rows">{rendered.slice(startIndex)}</div>
    </>
  );
}

function SideChatDivider() {
  const { t } = useI18n();
  return (
    // Bottom margin only: the row above keeps its own gap (useSkipOffscreenRows).
    <div role="separator" className="mb-4 flex items-center gap-3 text-xs" style={{ color: "var(--text-dim)" }}>
      <span className="h-px flex-1" style={{ background: "var(--border)" }} />
      <span>{t("sideChat.divider")}</span>
      <span className="h-px flex-1" style={{ background: "var(--border)" }} />
    </div>
  );
}
