// Sending from the composer: a prompt that starts a run (shown at once as its bubble), a `!`
// command, and a steer or follow-up into a running one. What the server refuses, or may not
// have got, goes back to the composer.
import { useCallback, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { AttachedImage } from "@/lib/agent-session/agent-session-types";
import { countUserMessages, withoutMessage, type UnconfirmedSend } from "@/lib/agent-session/unconfirmed-send";
import { AgentCommandError, isPromptRejectedError, sendAgentCommand } from "@/lib/api/agent";
import type { SelectedModel } from "@/lib/api/models";
import type { DebugStreamCloseReason } from "@/lib/debug/debug-types";
import { parkedNewSessionDraftKey } from "@/lib/chat-input/draft-store";
import type { TranslationParams } from "@/lib/i18n/types";
import type { NoticeType } from "@/lib/agent-session/notice-queue";
import { userMessageKey } from "@/lib/agent-session/prompt-recovery";
import type { AgentMessage, SessionInfo } from "@/lib/types";
import type { RunState } from "./useRunState";
import type { SessionRuntime } from "./useSessionRuntime";

type RestoreSubmission = (text: string, images: Array<{ data: string; mimeType: string }> | undefined, targetDraftKey: string | undefined) => void;

interface Options {
  runtime: SessionRuntime;
  session: SessionInfo | null;
  isNew: boolean;
  newSessionCwd: string | null;
  newSessionModel: SelectedModel | null;
  setPendingModel: (model: SelectedModel) => void;
  composerDraftKey: string | undefined;
  view: {
    entryIdsRef: RefObject<string[]>;
    messagesRef: RefObject<AgentMessage[]>;
    setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
  };
  run: Pick<RunState, "dispatch" | "setAgentRunning" | "setAgentPhase">;
  newSession: {
    ensuringNewSessionRef: RefObject<Promise<string | null> | null>;
    ensureNewSession: () => Promise<string | null>;
    promoteNewSession: (messageCount?: number, firstMessage?: string) => void;
    restoreSubmission: RestoreSubmission;
  };
  stream: {
    cancelEventStreamGrace: () => void;
    closeEvents: (reason?: DebugStreamCloseReason) => void;
    ensureEventsConnected: (sid: string) => Promise<void>;
  };
  delivery: {
    optimisticUserMessageKeyRef: RefObject<string | null>;
    optimisticUserMessageRef: RefObject<AgentMessage | null>;
    landedPromptRunIdRef: RefObject<number | null>;
    unconfirmedSendRef: RefObject<UnconfirmedSend | null>;
    releaseUnconfirmedSend: () => void;
    addUnconfirmedSendNotice: () => void;
  };
  settlement: {
    waitForPromptSettlement: (sid: string, runId?: number) => Promise<void>;
    reconcileAgentState: (sid: string) => Promise<void>;
  };
  scroll: {
    pendingScrollToUserRef: RefObject<boolean>;
    setPromptAnchorActive: (active: boolean) => void;
  };
  edit: {
    editEntryId: string | null;
    setEdit: (entryId: string | null) => void;
  };
  handleNavigate: (entryId: string) => Promise<boolean>;
  executeBash: (command: string, excludeFromContext: boolean) => Promise<void>;
  addNotice: (notice: { message: string; type?: NoticeType }) => void;
  translate: (key: string, params?: TranslationParams) => string;
}

export function usePromptSend({
  runtime, session, isNew, newSessionCwd, newSessionModel, setPendingModel, composerDraftKey, view, run, newSession, stream, delivery,
  settlement, scroll, edit, handleNavigate, executeBash, addNotice, translate,
}: Options) {
  const { sessionIdRef, sessionHookMountedRef, agentRunningRef, rpcPromptPendingRef, bashRunningRef, promptRunIdRef } = runtime;
  const { entryIdsRef, messagesRef, setMessages } = view;
  const { dispatch, setAgentRunning, setAgentPhase } = run;
  const { ensuringNewSessionRef, ensureNewSession, promoteNewSession, restoreSubmission } = newSession;
  const { cancelEventStreamGrace, closeEvents, ensureEventsConnected } = stream;
  const {
    optimisticUserMessageKeyRef, optimisticUserMessageRef, landedPromptRunIdRef, unconfirmedSendRef, releaseUnconfirmedSend, addUnconfirmedSendNotice,
  } = delivery;
  const { waitForPromptSettlement, reconcileAgentState } = settlement;
  const { pendingScrollToUserRef, setPromptAnchorActive } = scroll;
  const { editEntryId, setEdit } = edit;
  // The composer's folder, once a refused prompt reported it no longer exists (#1422).
  const [promptMissingCwd, setPromptMissingCwd] = useState<string | null>(null);

  const handleSend = useCallback(async (message: string, images?: AttachedImage[]) => {
    const trimmedMessage = message.trim();
    if (!trimmedMessage && !images?.length) return;
    const isBashCommand = !images?.length && trimmedMessage.startsWith("!");
    // A `!` command may run beside a run, as in pi's TUI; one at a time.
    if (bashRunningRef.current || (agentRunningRef.current && !isBashCommand)) {
      // pi's TUI says why a second command waits.
      if (bashRunningRef.current && isBashCommand) addNotice({ type: "warning", message: translate("chat.bashAlreadyRunning") });
      restoreSubmission(message, images, composerDraftKey);
      return;
    }
    if (editEntryId) {
      // Navigate and prompt are two RPCs: a prompt rejected after navigating
      // keeps the new leaf until the server can apply both atomically.
      const entryId = editEntryId;
      setEdit(null);
      if (!(await handleNavigate(entryId))) {
        setEdit(entryId);
        restoreSubmission(message, images, composerDraftKey);
        return;
      }
    }
    const isSlashCommandPrompt = !images?.length && trimmedMessage.startsWith("/");

    if (isBashCommand) {
      const isExcluded = trimmedMessage.startsWith("!!");
      const bashCmd = (isExcluded ? trimmedMessage.slice(2) : trimmedMessage.slice(1)).trim();
      if (!bashCmd) {
        restoreSubmission(message, images, composerDraftKey);
        return;
      }
      await executeBash(bashCmd, isExcluded);
      return;
    }

    const promptRunId = promptRunIdRef.current + 1;
    cancelEventStreamGrace();
    rpcPromptPendingRef.current = true;

    const imageBlocks = images?.map((img) => ({ type: "image" as const, source: { type: "base64" as const, media_type: img.mimeType, data: img.data } }));
    const userMsg: AgentMessage = {
      role: "user",
      content: imageBlocks?.length
        ? [...(message.trim() ? [{ type: "text" as const, text: message }] : []), ...imageBlocks]
        : message,
      timestamp: Date.now(),
    };
    // What the view holds before the bubble: its last saved entry, and the same
    // text already sent since (the run messages the stream added), for #1432.
    const userKey = userMessageKey(userMsg);
    const savedViewIds = entryIdsRef.current;
    const lastEntryIdAtSend = savedViewIds.at(-1) ?? null;
    const sameTextAfterSend = countUserMessages(messagesRef.current.slice(savedViewIds.length), userKey);
    setMessages((prev) => [...prev, userMsg]);
    optimisticUserMessageKeyRef.current = userKey;
    optimisticUserMessageRef.current = userMsg;
    promptRunIdRef.current = promptRunId;
    agentRunningRef.current = true;
    setAgentRunning(true);
    setAgentPhase(isSlashCommandPrompt ? { kind: "running_command" } : { kind: "waiting_model" });
    dispatch({ type: "start" });
    pendingScrollToUserRef.current = true;
    setPromptAnchorActive(true);

    // A queued prompt (parked behind compaction, or queued into a run) is not a
    // sent message yet: the queue rows show it, and the transcript shows it when
    // the flush delivers it. Drop the optimistic bubble for it.
    const dropOptimisticUserMessage = () => {
      setMessages((prev) => {
        const index = prev.lastIndexOf(userMsg);
        return index === -1 ? prev : [...prev.slice(0, index), ...prev.slice(index + 1)];
      });
      optimisticUserMessageKeyRef.current = null;
    };
    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    let sentSessionId: string | null = null;
    let promptRequestStarted = false;

    try {
      if (isNew && newSessionCwd) {
        const selectedModel = newSessionModel;
        const existingSid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
        const sid = existingSid ?? await ensureNewSession();

        if (!sid) throw new Error("Unable to create a session for the prompt");
        sentSessionId = sid;
        if (selectedModel) {
          setPendingModel(selectedModel);
          if (existingSid) {
            await sendAgentCommand(sid, { type: "set_model", provider: selectedModel.provider, modelId: selectedModel.modelId });
          }
        }
        // Switching sessions unmounts this composer and closes its stream. The
        // prompt still goes out, so the new session runs and gets its sidebar
        // row instead of losing the submitted text (#1146).
        if (sessionHookMountedRef.current) {
          await ensureEventsConnected(sid).catch((error) => {
            if (sessionHookMountedRef.current) throw error;
          });
        }
        promptRequestStarted = true;
        const queuedAck = await sendAgentCommand<{ queued?: boolean }>(sid, {
          type: "prompt",
          message,
          ...(piImages?.length ? { images: piImages } : {}),
        });
        if (queuedAck?.queued) dropOptimisticUserMessage();
        promoteNewSession(1, message);
      } else if (session) {
        sentSessionId = session.id;
        await ensureEventsConnected(session.id);
        promptRequestStarted = true;
        const queuedAck = await sendAgentCommand<{ queued?: boolean }>(session.id, {
          type: "prompt",
          message,
          ...(piImages?.length ? { images: piImages } : {}),
        });
        if (queuedAck?.queued) dropOptimisticUserMessage();
      } else {
        throw new Error("No active session for the prompt");
      }
      setPromptMissingCwd(null);
      if (isSlashCommandPrompt && sentSessionId) {
        void waitForPromptSettlement(sentSessionId, promptRunId);
      }
    } catch (e) {
      console.error("Failed to send message:", e);
      const definitivelyRejected = !promptRequestStarted || isPromptRejectedError(e);
      // A transport/proxy failure after dispatch is ambiguous: the server may
      // have accepted the prompt before the response was lost. Keep SSE alive
      // and the bubble until server state confirms the run is idle; the text
      // goes back only if the server never got it (settleUnconfirmedSend).
      // Nothing is sent again (#1432).
      if (!definitivelyRejected && sentSessionId) {
        if (landedPromptRunIdRef.current !== promptRunId) {
          unconfirmedSendRef.current = {
            runId: promptRunId,
            sid: sentSessionId,
            message,
            images,
            draftKey: composerDraftKey,
            parkedDraftKey: isNew && newSessionCwd ? parkedNewSessionDraftKey(newSessionCwd) : null,
            lastEntryIdAtSend,
            sameTextAfterSend,
            bubble: userMsg,
            key: userKey,
            command: isSlashCommandPrompt,
          };
          if (!sessionHookMountedRef.current) releaseUnconfirmedSend();
        }
        void waitForPromptSettlement(sentSessionId, promptRunId);
        return;
      }
      rpcPromptPendingRef.current = false;
      setMessages((prev) => withoutMessage(prev, userMsg));
      // A folder that no longer exists never reached the model: the composer's
      // banner names it (translated) instead of the server's English notice.
      if (e instanceof AgentCommandError && e.missingCwd) setPromptMissingCwd(e.missingCwd);
      else addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      restoreSubmission(message, images, composerDraftKey);
      optimisticUserMessageKeyRef.current = null;
      // Rejection only describes this submission. Another tab or an event we
      // missed may still have a real run active for the same session, so keep
      // its SSE connection until server state says the wrapper is idle.
      if (sentSessionId) {
        void reconcileAgentState(sentSessionId);
        return;
      }
      agentRunningRef.current = false;
      closeEvents("send_failed");
      setAgentRunning(false);
      setAgentPhase(null);
      dispatch({ type: "end" });
    }
  }, [
    addNotice, agentRunningRef, bashRunningRef, cancelEventStreamGrace, closeEvents, composerDraftKey, dispatch, editEntryId, ensureEventsConnected,
    ensureNewSession, ensuringNewSessionRef, entryIdsRef, executeBash, handleNavigate, isNew, landedPromptRunIdRef, messagesRef, newSessionCwd,
    newSessionModel, optimisticUserMessageKeyRef, optimisticUserMessageRef, pendingScrollToUserRef, promoteNewSession, promptRunIdRef,
    reconcileAgentState, releaseUnconfirmedSend, restoreSubmission, rpcPromptPendingRef, session, sessionHookMountedRef, sessionIdRef, setAgentPhase,
    setAgentRunning, setEdit, setMessages, setPendingModel, setPromptAnchorActive, translate, unconfirmedSendRef, waitForPromptSettlement,
  ]);

  // Let AgentSession.prompt decide atomically whether to queue against the
  // current run or start a new turn if it settled while the request was in
  // flight. Direct steer/followUp calls can strand a message in an idle queue.
  const sendStreamingPrompt = useCallback(async (
    message: string,
    behavior: "steer" | "followUp",
    images?: AttachedImage[],
  ) => {
    const sid = sessionIdRef.current;
    const restore = () => restoreSubmission(message, images, composerDraftKey);
    // A pending history edit must branch when sent, never join the current run.
    if (editEntryId) {
      restore();
      return;
    }
    if (!sid) {
      restore();
      addNotice({ type: "error", message: "No active session for the queued message" });
      return;
    }
    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    try {
      await sendAgentCommand(sid, {
        type: "prompt",
        message,
        streamingBehavior: behavior,
        ...(piImages?.length ? { images: piImages } : {}),
      });
    } catch (e) {
      console.error("Failed to submit streaming prompt:", e);
      restore();
      // A transport failure after dispatch is ambiguous: the server may have
      // accepted the queued prompt before the response was lost, so the notice
      // says the send is unconfirmed instead of failed (#1432).
      if (e instanceof AgentCommandError && e.missingCwd) {
        setPromptMissingCwd(e.missingCwd);
        return;
      }
      if (isPromptRejectedError(e)) addNotice({ type: "error", message: e.message });
      else addUnconfirmedSendNotice();
    }
  }, [addNotice, addUnconfirmedSendNotice, composerDraftKey, editEntryId, restoreSubmission, sessionIdRef]);

  const handleSteer = useCallback(async (message: string, images?: AttachedImage[]) => {
    await sendStreamingPrompt(message, "steer", images);
  }, [sendStreamingPrompt]);

  const handlePromptWithStreamingBehavior = useCallback(async (
    message: string,
    behavior: "steer" | "followUp",
    images?: AttachedImage[],
  ) => {
    await sendStreamingPrompt(message, behavior, images);
  }, [sendStreamingPrompt]);

  const handleFollowUp = useCallback(async (message: string, images?: AttachedImage[]) => {
    await sendStreamingPrompt(message, "followUp", images);
  }, [sendStreamingPrompt]);

  return { promptMissingCwd, handleSend, handleSteer, handleFollowUp, handlePromptWithStreamingBehavior };
}
