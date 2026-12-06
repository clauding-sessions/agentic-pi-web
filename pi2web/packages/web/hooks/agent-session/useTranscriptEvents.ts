// The stream's events that write the transcript while a run goes: the streamed reply, the
// messages pi completes (a delivered prompt, a steer, a tool's result), and the tool calls running.
import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { normalizeToolCalls } from "@pi2web/shared/normalize";
import { isHiddenCustomMessage } from "@pi2web/shared/message-display";
import { withTranscriptNotices, type TranscriptNotice } from "@pi2web/shared/transcript-notices";
import {
  isNestedToolExecutionEvent,
  isSystemMessageEvent,
  toolResultFromExecutionEnd,
  type AgentEventLike,
  type ClientAssistantMessageEvent,
} from "@/lib/agent-session/agent-event-wire";
import { liveToolResult, withToolEnded, withToolProgress, withToolResult, withToolStarted } from "@/lib/agent-session/tool-events";
import { CODEMODE_TOOL_NAME, getCodemodeProgress } from "@/lib/tools/codemode-view";
import { withLiveUserEntryId, type DeliveredUserMessage } from "@/lib/transcript/message-keys";
import { userMessageKey } from "@/lib/agent-session/prompt-recovery";
import { applyToolClockEvent, withoutToolClock } from "@/lib/tools/tool-clock";
import { getToolExecutionProgress } from "@/lib/tools/tool-execution-progress";
import type { AgentMessage, ToolResultMessage } from "@/lib/types";
import type { RunState } from "./useRunState";
import type { SessionRuntime } from "./useSessionRuntime";

interface Options {
  runtime: SessionRuntime;
  run: Pick<RunState, "dispatch" | "setAgentPhase" | "setToolClocks" | "setActiveToolResults">;
  setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
  setLiveUserEntryIds: Dispatch<SetStateAction<ReadonlyMap<AgentMessage, string>>>;
  delivery: {
    optimisticUserMessageKeyRef: RefObject<string | null>;
    optimisticUserMessageRef: RefObject<AgentMessage | null>;
    markPromptLanded: () => void;
  };
  idleMessageReadsRef: RefObject<((sid: string) => void) | null>;
  refreshContextUsage: (sid: string) => Promise<void>;
  followLiveOutput: () => void;
  onToolEnd?: (toolName: string) => void;
}

export function useTranscriptEvents({
  runtime, run, setMessages, setLiveUserEntryIds, delivery, idleMessageReadsRef, refreshContextUsage, followLiveOutput, onToolEnd,
}: Options) {
  const { sessionIdRef, agentRunningRef } = runtime;
  const { dispatch, setAgentPhase, setToolClocks, setActiveToolResults } = run;
  const { optimisticUserMessageKeyRef, optimisticUserMessageRef, markPromptLanded } = delivery;
  // The last user message_end shown, until the wrapper's user_message_entry names its entry.
  const deliveredUserMessageRef = useRef<DeliveredUserMessage | null>(null);

  return useCallback((event: AgentEventLike) => {
    switch (event.type) {
      case "message_start":
      case "message_update": {
        // Ignore streaming events arriving after this run already finished
        // (e.g. SSE data buffered while the tab was frozen, flushed after
        // reconcile) — they would resurrect a ghost streaming bubble.
        if (!agentRunningRef.current) break;
        // Transcript system messages (prompt and tool loadout) are filtered
        // server-side; keep them out of the chat should one arrive.
        if (isSystemMessageEvent(event)) break;
        if (event.type === "message_start") {
          const msg = event.message as AgentMessage | undefined;
          if (msg?.role === "user") break;
          if (msg?.role === "assistant") {
            dispatch({ type: "snapshot", message: msg });
            if (msg.content.length > 0) setAgentPhase(null);
          } else if (msg) {
            setAgentPhase(null);
          }
        } else {
          const delta = event.assistantMessageEvent as ClientAssistantMessageEvent | undefined;
          if (delta) {
            dispatch({ type: "delta", event: delta });
            if (delta.type !== "toolcall_start" && delta.type !== "toolcall_delta") {
              setAgentPhase(null);
            }
          }
        }
        followLiveOutput();
        break;
      }
      case "user_message_entry": {
        // The entry pi appended for the user message_end just before (#1746).
        const delivered = deliveredUserMessageRef.current;
        deliveredUserMessageRef.current = null;
        setLiveUserEntryIds((ids) => withLiveUserEntryId(ids, delivered, event));
        break;
      }
      case "message_end": {
        // Same late-event guard: after reconcile finished this run,
        // loadSession already loaded this message from the session file —
        // appending it again would duplicate it.
        if (!agentRunningRef.current) {
          // An extension's sendMessage({ display: true }) while idle (a timer, a
          // watcher): pi appends it to the session before this event, so a session
          // read (the live wrapper's SessionManager) shows it, as pi's TUI prints it at once.
          const idle = event.message as { role?: AgentMessage["role"]; display?: boolean } | undefined;
          if (idle?.role === "custom" && !isHiddenCustomMessage(idle) && sessionIdRef.current) {
            idleMessageReadsRef.current?.(sessionIdRef.current);
          }
          break;
        }
        if (isSystemMessageEvent(event)) break;
        const completed = event.message as AgentMessage | undefined;
        if (completed && completed.role === "user") {
          // Delivered steering/follow-up messages surface here as user
          // messages. The run's initial prompt also emits one, but handleSend
          // already appended it optimistically. Consume only the still-adjacent
          // optimistic bubble; later same-text queue deliveries must render.
          const delivered = normalizeToolCalls(completed);
          const deliveredKey = userMessageKey(delivered);
          const optimisticKey = optimisticUserMessageKeyRef.current;
          optimisticUserMessageKeyRef.current = null;
          const bubble = optimisticKey === deliveredKey ? optimisticUserMessageRef.current : null;
          deliveredUserMessageRef.current = { timestamp: delivered.timestamp, messages: bubble ? [bubble, delivered] : [delivered] };
          // While the run's own bubble waits, a delivered user message is its prompt.
          if (optimisticKey) markPromptLanded();
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (optimisticKey && last?.role === "user" && userMessageKey(last) === optimisticKey) {
              return optimisticKey === deliveredKey
                ? prev
                : [...prev.slice(0, -1), delivered];
            }
            return [...prev, delivered];
          });
        } else if (completed) {
          // pi's notices.* (#1265): the wrapper sends them beside the message.
          const notices = Array.isArray(event.transcriptNotices) ? event.transcriptNotices as TranscriptNotice[] : undefined;
          setMessages((prev) => [...prev, withTranscriptNotices(normalizeToolCalls(completed), notices)]);
          if (completed.role === "toolResult") {
            const callId = (completed as ToolResultMessage).toolCallId;
            setToolClocks((prev) => withoutToolClock(prev, callId));
            setActiveToolResults((prev) => withToolResult(prev, callId, undefined));
          }
          if (completed.role === "assistant") {
            const sid = sessionIdRef.current;
            if (sid) void refreshContextUsage(sid);
          }
        }
        dispatch({ type: "end" });
        setAgentPhase({ kind: "waiting_model" });
        break;
      }
      case "tool_execution_start": {
        // A call a tool made itself (a codemode script's) belongs to its
        // parent's card; listed here it would show as a top-level running tool,
        // and a call cut off by its script can end after the parent did.
        if (isNestedToolExecutionEvent(event)) break;
        const id = event.toolCallId as string;
        const name = event.toolName as string;
        const startedAt = performance.now();
        setToolClocks((prev) => applyToolClockEvent(prev, event, startedAt));
        setAgentPhase((prev) => withToolStarted(prev, id, name));
        break;
      }
      case "tool_execution_update": {
        if (isNestedToolExecutionEvent(event)) break;
        const id = event.toolCallId as string;
        const name = event.toolName as string;
        const live = liveToolResult(id, name, event.partialResult as Partial<ToolResultMessage> | undefined);
        if (live) setActiveToolResults((prev) => withToolResult(prev, id, live));
        const progress = name === CODEMODE_TOOL_NAME
          ? getCodemodeProgress(event.partialResult)
          : getToolExecutionProgress(event.partialResult);
        setAgentPhase((prev) => withToolProgress(prev, id, name, progress));
        break;
      }
      case "tool_execution_end": {
        if (isNestedToolExecutionEvent(event)) break;
        const id = event.toolCallId as string;
        onToolEnd?.(event.toolName as string);
        const endedAt = performance.now();
        setToolClocks((prev) => applyToolClockEvent(prev, event, endedAt));
        const result = toolResultFromExecutionEnd(event);
        setActiveToolResults((prev) => withToolResult(prev, id, result));
        setAgentPhase((prev) => withToolEnded(prev, id));
        break;
      }
    }
  }, [
    agentRunningRef, dispatch, followLiveOutput, idleMessageReadsRef, markPromptLanded, onToolEnd, optimisticUserMessageKeyRef,
    optimisticUserMessageRef, refreshContextUsage, sessionIdRef, setActiveToolResults, setAgentPhase, setLiveUserEntryIds, setMessages, setToolClocks,
  ]);
}
