// The chat transcript's rows: which message shows where, and how a finished turn folds its steps
// (thinking, tool calls, extension messages) into "process details" above its final answer. The
// chat renders these rows; nothing here touches React or the DOM.
import { collapsesProcessDetails, countToolCallBlocks, findFinalAssistantIndex, getDisplayableAssistantBlocks, hasAssistantAnswer, sumCost } from "@/lib/transcript/message-display";
import { getTurnDurationMs } from "@/lib/transcript/turn-duration";
import { getFinalAnswerViews, keepWrittenFiles, type FinalAnswerViews } from "@/lib/transcript/turn-views";
import { extractTurnWrittenFiles, type WrittenFile } from "@/lib/transcript/turn-written-files";
import type { AgentMessage, AssistantContentBlock, AssistantMessage, ToolResultMessage } from "@/lib/types";
import { hasTurnRef, isHiddenCustomMessage } from "@pi2web/shared/message-display";
import { getTranscriptNotices, summarizeCacheMisses, type CacheMissSummary } from "@pi2web/shared/transcript-notices";

/** How one message row shows; unset fields take the message's own defaults. */
export interface MessageRowOptions {
  /** False: the row is inside process details, whose group holds the minimap's ref. */
  attachRef?: boolean;
  keyPrefix?: string;
  /** A view of the message to show instead of the stored one (a final answer's part). */
  messageOverride?: AgentMessage;
  showTimestamp?: boolean;
  writtenFiles?: WrittenFile[];
  /** The turn's answer was cut off: offer Compact under it. */
  recoverTruncation?: boolean;
  turnDurationMs?: number;
  /** False: the stored message's notices go elsewhere (under its answer). */
  withNotices?: boolean;
}

export interface ProcessRow {
  kind: "process";
  /** The turn's first message: its key. */
  startIndex: number;
  /** The minimap's ref of the first step that has one. */
  refIndex?: number;
  messageCount: number;
  toolCallCount: number;
  durationMs?: number;
  cost?: number;
  cacheMisses?: CacheMissSummary;
  /** The turn has an answer below: the details start folded. */
  answered: boolean;
  /** A search hit is inside: the details open. */
  reveal: boolean;
  steps: TranscriptRow[];
}

export type TranscriptRow =
  | { kind: "message"; index: number; options: MessageRowOptions }
  /** The notice lines of a step that shows nothing else. */
  | { kind: "notices"; index: number }
  | ProcessRow;

export interface TranscriptInput {
  messages: AgentMessage[];
  turnAnchors: boolean[];
  entryIds: readonly (string | undefined)[];
  /** A run or a streamed reply is under way: the last turn shows flat, as it grows. */
  live: boolean;
  isStreaming: boolean;
  /** Each message's index among the minimap's refs (turnRefIndices). */
  refIndexByMessage: ReadonlyMap<number, number>;
  /** The search hit being scrolled to: its entry, and the block inside it. */
  search: { entryId: string; block?: AssistantContentBlock } | null;
  /** Keeps a final answer's views stable between renders (getFinalAnswerViews). */
  finalAnswerViews: WeakMap<AssistantMessage, FinalAnswerViews>;
  toolResults: ReadonlyMap<string, ToolResultMessage>;
  cwd: string | undefined;
}

/** The index of the last element that passes `test`, or -1. */
function lastIndexWhere<T>(list: readonly T[], test: (item: T) => boolean): number {
  for (let index = list.length - 1; index >= 0; index -= 1) if (test(list[index] as T)) return index;
  return -1;
}

/** The last user message: where a new prompt scrolls to. */
export function lastUserIndex(messages: readonly AgentMessage[]): number {
  return lastIndexWhere(messages, (message) => message.role === "user");
}

/** Each message with a minimap ref (a turn's start, an assistant message), numbered in order. */
export function turnRefIndices(messages: readonly AgentMessage[], turnAnchors: readonly boolean[]): Map<number, number> {
  const indices = new Map<number, number>();
  messages.forEach((message, index) => {
    if (hasTurnRef(message, turnAnchors[index] ?? false)) indices.set(index, indices.size);
  });
  return indices;
}

/**
 * Whether an assistant message shows its time: only the last assistant message of its turn does,
 * and not while it is the tail still streaming (the streaming reply shows the live time).
 */
export function showsTimestamp(message: AgentMessage, index: number, messages: readonly AgentMessage[], turnAnchors: readonly boolean[], isStreaming: boolean): boolean {
  if (message.role !== "assistant") return false;
  for (let next = index + 1; next < messages.length; next += 1) {
    if (turnAnchors[next]) break;
    if (messages[next]?.role === "assistant") return false;
  }
  return !(isStreaming && index === messages.length - 1);
}

/** The rows of the transcript, oldest first. */
export function layoutTranscript(input: TranscriptInput): TranscriptRow[] {
  const { messages, turnAnchors, entryIds } = input;
  // A compaction summary or a subagent's completion can sit after the last user message and own
  // the still-streaming segment: the live tail is the last anchored turn.
  const lastAnchor = lastIndexWhere(turnAnchors, Boolean);
  const row = (index: number, options: MessageRowOptions = {}): TranscriptRow => ({ kind: "message", index, options });
  const searched = (index: number) => Boolean(input.search && input.search.entryId === entryIds[index]);
  const rows: TranscriptRow[] = [];

  for (let index = 0; index < messages.length;) {
    const anchored = turnAnchors[index];
    if (!anchored && index !== 0) {
      rows.push(row(index));
      index += 1;
      continue;
    }

    // The first history page starts at a fixed entry count, so a turn longer than that page
    // begins without its anchor. Its leading segment is grouped anyway instead of flattened.
    const userIndex = anchored ? index : -1;
    const start = anchored ? index : 0;
    let end = index + 1;
    while (end < messages.length && !turnAnchors[end]) end += 1;

    const finalIndex = findFinalAssistantIndex(messages, userIndex, end);
    const liveTail = input.live && end === messages.length && userIndex === lastAnchor;
    if (finalIndex === -1 || liveTail) {
      for (let step = start; step < end; step += 1) rows.push(row(step));
      index = end;
      continue;
    }

    if (anchored) rows.push(row(userIndex));
    // A leading segment without its anchor has no start time, and neither has the bubble a send
    // shows at once: it carries the browser's clock, not pi's, until the reload after the run
    // brings the session file's entry (the only kind with an entry id).
    const durationMs = anchored && entryIds[userIndex] ? getTurnDurationMs(messages, userIndex, end) : undefined;
    const finalViews = getFinalAnswerViews(input.finalAnswerViews, messages[finalIndex] as AssistantMessage);
    const answer = finalViews.answer;

    const steps: TranscriptRow[] = [];
    let messageCount = 0;
    let toolCallCount = 0;
    let refIndex: number | undefined;
    let reveal = false;
    for (let step = userIndex + 1; step <= finalIndex; step += 1) {
      const message = messages[step] as AgentMessage;
      if (message.role === "custom") {
        // Not counted either: a turn whose only extra is a hidden message has no process details.
        if (isHiddenCustomMessage(message)) continue;
        reveal ||= searched(step);
        messageCount += 1;
        steps.push(row(step, { attachRef: false, keyPrefix: "process" }));
        continue;
      }
      if (message.role !== "assistant") continue;
      const shown = step === finalIndex ? finalViews.process : message;
      // The final message's notices go under its answer when it has one.
      const withNotices = step !== finalIndex || !answer;
      const blocks = getDisplayableAssistantBlocks(shown);
      if (blocks.length === 0) {
        if (withNotices && getTranscriptNotices(message).length > 0) steps.push({ kind: "notices", index: step });
        continue;
      }
      refIndex ??= input.refIndexByMessage.get(step);
      toolCallCount += countToolCallBlocks(blocks);
      messageCount += 1;
      reveal ||= searched(step) && (!input.search?.block || blocks.includes(input.search.block));
      steps.push(row(step, { attachRef: false, keyPrefix: "process", messageOverride: shown, showTimestamp: false, withNotices }));
    }

    // Only notice lines, from steps that show nothing else: no fold for them.
    if (messageCount === 0) rows.push(...steps);
    else if (steps.length > 0) {
      // The steps inside the fold: the final message's own notices and usage go under its answer.
      const folded = messages.slice(userIndex + 1, answer ? finalIndex : finalIndex + 1);
      rows.push({
        kind: "process", startIndex: start, refIndex, messageCount, toolCallCount, durationMs,
        cost: sumCost(folded), cacheMisses: summarizeCacheMisses(folded), answered: collapsesProcessDetails(answer), reveal, steps,
      });
    }

    if (answer) {
      // Each tool call is stored as its own assistant entry, so the final answer alone carries no
      // record of what the turn wrote: the files come from the write and edit calls of the turn.
      const turnContent: AssistantContentBlock[] = [];
      for (let step = userIndex + 1; step <= finalIndex; step += 1) {
        const message = messages[step];
        if (message?.role === "assistant") turnContent.push(...((message as AssistantMessage).content ?? []));
      }
      rows.push(row(finalIndex, {
        messageOverride: answer,
        writtenFiles: keepWrittenFiles(finalViews, extractTurnWrittenFiles(turnContent, input.toolResults, input.cwd)),
        // Without process details the turn's time goes under the answer.
        turnDurationMs: steps.length === 0 ? durationMs : undefined,
        recoverTruncation: end === messages.length && !input.isStreaming && !hasAssistantAnswer(answer),
      }));
    }
    for (let step = finalIndex + 1; step < end; step += 1) rows.push(row(step));
    index = end;
  }
  return rows;
}
