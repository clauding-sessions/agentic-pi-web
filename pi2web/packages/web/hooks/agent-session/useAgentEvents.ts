// What the session's event stream says, applied to the chat: a run's start and end, a command's
// prompt done, retries, compactions, a `!` command's output, extension UI; the transcript's own
// events go to useTranscriptEvents.
import { useCallback, type RefObject } from "react";
import { stripAnsi } from "@pi2web/shared/ansi";
import type { AgentEndInfo } from "@/lib/agent-session/agent-session-types";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import { normalizeQueuedMessages, readCompactResult } from "@/lib/agent-session/live-state";
import type { AgentEventLike } from "@/lib/agent-session/agent-event-wire";
import { readAgentState, type AgentStateResponse } from "@/lib/api/agent";
import { removeExtensionUiRequest, retainExtensionUiRequests } from "@/lib/extensions/extension-ui-queue";
import type { ExtensionUiRequest } from "@/lib/extensions/extension-ui-types";
import type { NoticeType } from "@/lib/agent-session/notice-queue";
import { deleteSessionViewSnapshot } from "@/lib/agent-session/session-view-cache";
import { extensionErrorMessage } from "@/lib/agent-session/startup-issues";
import { endedToolClocks } from "@/lib/tools/tool-clock";
import type { AgentEventStream } from "./useAgentEventStream";
import type { ExtensionUi } from "./useExtensionUi";
import type { RunState } from "./useRunState";
import type { SessionRuntime } from "./useSessionRuntime";

interface Options {
  runtime: SessionRuntime;
  stream: Pick<AgentEventStream, "handleAgentEventRef" | "cancelEventStreamGrace" | "scheduleEventStreamClose" | "eventConnection">;
  run: Pick<RunState, "dispatch" | "settleUiStage" | "setAgentRunning" | "setAgentPhase" | "setToolClocks" | "setRetryInfo" | "setIsCompacting" | "setCompactError" | "setCompactResult" | "setQueuedMessages" | "setPendingBash">;
  extensionUi: Pick<ExtensionUi, "setExtensionDialogs" | "setExtensionCustomUis" | "setExtensionStatuses" | "setExtensionWidgets" | "handleExtensionUiRequest">;
  delivery: {
    optimisticUserMessageKeyRef: RefObject<string | null>;
    markPromptLanded: () => void;
  };
  usage: {
    contextUsageRequestIdRef: RefObject<number>;
    applyLiveUsage: (state: AgentStateResponse | undefined, sid: string, runId: number, requestId: number) => void;
    refreshContextUsage: (sid: string) => Promise<void>;
  };
  loadSession: (sid: string) => Promise<unknown>;
  notifyPromptStage: (runId: number, aborted?: boolean, subagentsActive?: boolean) => boolean;
  syncLiveModel: (state?: AgentStateResponse) => void;
  setSystemPrompt: (prompt: string | null) => void;
  addNotice: (notice: { message: string; type?: NoticeType }) => void;
  handleTranscriptEvent: (event: AgentEventLike) => void;
  chatInputRef?: RefObject<ChatInputHandle | null>;
  onSessionEnded?: (sessionId: string) => void;
  onAgentEnd?: (end: AgentEndInfo) => void;
}

export function useAgentEvents({
  runtime, stream, run, extensionUi, delivery, usage, loadSession, notifyPromptStage, syncLiveModel, setSystemPrompt, addNotice,
  handleTranscriptEvent, chatInputRef, onSessionEnded, onAgentEnd,
}: Options) {
  const { sessionIdRef, sessionHookMountedRef, endedSessionRef, agentRunningRef, sdkAgentActiveRef, rpcPromptPendingRef, bashRunningRef, promptRunIdRef } = runtime;
  const { handleAgentEventRef, cancelEventStreamGrace, scheduleEventStreamClose, eventConnection } = stream;
  const {
    dispatch, settleUiStage, setAgentRunning, setAgentPhase, setToolClocks, setRetryInfo, setIsCompacting, setCompactError, setCompactResult,
    setQueuedMessages, setPendingBash,
  } = run;
  const { setExtensionDialogs, setExtensionCustomUis, setExtensionStatuses, setExtensionWidgets, handleExtensionUiRequest } = extensionUi;
  const { optimisticUserMessageKeyRef, markPromptLanded } = delivery;
  const { contextUsageRequestIdRef, applyLiveUsage, refreshContextUsage } = usage;

  const handleAgentEvent = useCallback((event: AgentEventLike) => {
    if (endedSessionRef.current) return;
    switch (event.type) {
      case "session_ended": {
        const sid = sessionIdRef.current;
        if (!sid || event.sessionId !== sid) return;
        // The owner leaves the session (a fresh composer, or the tab closes) and this view
        // unmounts; until then nothing reconnects, which would start the runtime again.
        endedSessionRef.current = sid;
        cancelEventStreamGrace();
        eventConnection.close();
        deleteSessionViewSnapshot(sid);
        onSessionEnded?.(sid);
        return;
      }
      case "connected": {
        dispatch({ type: "end" });
        if (Array.isArray(event.pendingExtensionUiIds)) {
          // The server replays what it still holds right after this event.
          const pending = new Set(event.pendingExtensionUiIds as string[]);
          setExtensionDialogs((queue) => retainExtensionUiRequests(queue, pending));
          setExtensionCustomUis((queue) => retainExtensionUiRequests(queue, pending));
        }
        // The replay that follows brings each running call's start with its elapsed time.
        setToolClocks(endedToolClocks);
        if (event.isStreaming === true) {
          cancelEventStreamGrace();
          sdkAgentActiveRef.current = true;
          agentRunningRef.current = true;
          setAgentRunning(true);
          // The server replays every tool call still running right after this
          // event, so start from none: a call that ended while the stream was
          // down must not stay listed.
          setAgentPhase({ kind: "waiting_model" });
        }
        // Opening the stream is what resumes an idle-reaped session, so the
        // mount's state read may have found no runtime and no usage to show.
        if (sessionIdRef.current) void refreshContextUsage(sessionIdRef.current);
        break;
      }
      case "agent_start":
        markPromptLanded();
        cancelEventStreamGrace();
        sdkAgentActiveRef.current = true;
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        // A retry's wait is over once its run starts, as pi's TUI shows it: the
        // successful auto_retry_end comes only with the retry's first complete
        // reply, which can stream for minutes.
        setRetryInfo(null);
        dispatch({ type: "start" });
        break;
      case "agent_end":
        // One logical prompt can emit multiple agent_end events before retrying,
        // compacting, or continuing messages queued by extension handlers.
        // Keep the stream open until prompt_done/agent_settled and the idle grace.
        if (!agentRunningRef.current) break;
        setAgentPhase(null);
        setRetryInfo(null);
        dispatch({ type: "end" });
        if (sessionIdRef.current) {
          const sid = sessionIdRef.current;
          const runId = promptRunIdRef.current;
          const usageRequestId = ++contextUsageRequestIdRef.current;
          loadSession(sid);
          readAgentState(sid)
            .then((d) => {
              if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return;
              syncLiveModel(d.state);
              applyLiveUsage(d.state, sid, runId, usageRequestId);
              if (d.state?.systemPrompt !== undefined) setSystemPrompt(d.state.systemPrompt ?? null);
              if (d.state?.extensionStatuses !== undefined) setExtensionStatuses(d.state.extensionStatuses ?? []);
              if (d.state?.extensionWidgets !== undefined) setExtensionWidgets(d.state.extensionWidgets ?? []);
              // Aborted turns can leave messages queued in pi (delivered with the
              // next turn); dead wrapper (no state) means the queue is gone.
              setQueuedMessages(normalizeQueuedMessages(d.state?.queuedMessages));
            })
            .catch(() => {});
        }
        break;
      case "agent_settled": {
        const agentWasActive = sdkAgentActiveRef.current;
        sdkAgentActiveRef.current = false;
        if (!agentWasActive || rpcPromptPendingRef.current) break;

        const sid = sessionIdRef.current;
        const wasRunning = settleUiStage();
        setIsCompacting(false);
        if (sid) {
          void loadSession(sid);
          scheduleEventStreamClose(sid);
        }
        if (wasRunning) {
          onAgentEnd?.({ sessionId: sessionIdRef.current, aborted: event.aborted === true, ...(event.subagentsActive === true ? { subagentsActive: true } : {}) });
        }
        break;
      }
      case "prompt_done":
        {
          markPromptLanded();
          const runId = promptRunIdRef.current;
          const promptWasPending = rpcPromptPendingRef.current;
          rpcPromptPendingRef.current = false;
          optimisticUserMessageKeyRef.current = null;
          const firstNotification = notifyPromptStage(runId, event.aborted === true, event.subagentsActive === true);
          if (!promptWasPending && !firstNotification) break;

          const sid = sessionIdRef.current;
          if (sid) void loadSession(sid);
          // An extension-injected agent may already have started before the
          // command's prompt_done. Keep that active stage visible and let its
          // agent_settled event perform the next completion transition.
          if (!sdkAgentActiveRef.current) {
            settleUiStage();
            if (sid) scheduleEventStreamClose(sid);
          }
        }
        break;
      case "prompt_error":
        addNotice({ type: "error", message: (event.errorMessage as string | undefined) ?? "Command failed" });
        break;
      case "extension_error":
        addNotice({
          type: "error",
          message: extensionErrorMessage(event.extensionPath, (event.error as string | undefined) ?? "Extension command failed"),
        });
        break;
      case "queue_update":
        markPromptLanded();
        setQueuedMessages({
          steering: [...((event.steering as string[] | undefined) ?? [])],
          followUp: [...((event.followUp as string[] | undefined) ?? [])],
        });
        break;
      case "auto_retry_start":
        setRetryInfo({ attempt: event.attempt as number, maxAttempts: event.maxAttempts as number, errorMessage: event.errorMessage as string | undefined });
        break;
      case "auto_retry_end":
        setRetryInfo(null);
        break;
      // A compaction's or branch summary's summarizer call failed and waits to try
      // again, on the same retry budget as a turn: pi's TUI shows the error and the
      // countdown, here the retry banner does for the wait, as for a turn's retry.
      case "summarization_retry_scheduled":
        setRetryInfo({ attempt: event.attempt as number, maxAttempts: event.maxAttempts as number, errorMessage: event.errorMessage as string | undefined });
        break;
      case "summarization_retry_attempt_start":
      case "summarization_retry_finished":
        setRetryInfo(null);
        break;
      case "auto_compaction_start":
      case "compaction_start":
        setIsCompacting(true);
        setCompactError(null);
        setCompactResult(null);
        break;
      case "auto_compaction_end":
      case "compaction_end":
        setIsCompacting(false);
        // pi sends summarization_retry_finished first; a stream down for that
        // retry missed it, and its banner would stay above an idle composer.
        setRetryInfo(null);
        if (event.errorMessage) {
          setCompactError(event.errorMessage as string);
          setCompactResult(null);
        } else if (!event.aborted) {
          setCompactResult(readCompactResult(event.result, (event.reason as string | undefined) ?? "auto"));
          if (sessionIdRef.current) loadSession(sessionIdRef.current);
        }
        break;
      case "bash_output": {
        // The wrapper's snapshot of a running `!` command's output tail.
        const output = event.output;
        if (!bashRunningRef.current || typeof output !== "string") break;
        // A slow stream may still carry the previous command's last snapshot.
        setPendingBash((pending) => (
          pending && !pending.result && pending.command === event.command ? { ...pending, liveOutput: output } : pending
        ));
        break;
      }
      case "editor_paste":
        if (typeof event.text === "string") chatInputRef?.current?.pasteText(stripAnsi(event.text));
        break;
      case "extension_ui_request":
        handleExtensionUiRequest(event as ExtensionUiRequest);
        break;
      case "extension_ui_closed":
        setExtensionDialogs((queue) => removeExtensionUiRequest(queue, event.id as string));
        break;
      default:
        handleTranscriptEvent(event);
    }
  }, [
    addNotice, agentRunningRef, applyLiveUsage, bashRunningRef, cancelEventStreamGrace, chatInputRef, contextUsageRequestIdRef, dispatch,
    endedSessionRef, eventConnection, handleExtensionUiRequest, handleTranscriptEvent, loadSession, markPromptLanded, notifyPromptStage, onAgentEnd,
    onSessionEnded, optimisticUserMessageKeyRef, promptRunIdRef, refreshContextUsage, rpcPromptPendingRef, scheduleEventStreamClose, sdkAgentActiveRef,
    sessionHookMountedRef, sessionIdRef, setAgentPhase, setAgentRunning, setCompactError, setCompactResult, setExtensionCustomUis, setExtensionDialogs,
    setExtensionStatuses, setExtensionWidgets, setIsCompacting, setPendingBash, setQueuedMessages, setRetryInfo, setSystemPrompt, setToolClocks,
    settleUiStage, syncLiveModel,
  ]);
  handleAgentEventRef.current = handleAgentEvent;
}
