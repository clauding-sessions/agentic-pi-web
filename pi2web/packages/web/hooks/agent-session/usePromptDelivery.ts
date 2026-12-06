// Whether a sent prompt reached the server: its optimistic bubble until pi delivers it, the run
// it is known to have started, and a send whose request failed without a refusal (#1432),
// settled by a later session read or given back to the composer.
import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import {
  unconfirmedSendOutcome,
  withoutMessage,
  type ReadContext,
  type UnconfirmedSend,
} from "@/lib/agent-session/unconfirmed-send";
import { restoreDraftSubmission } from "@/lib/chat-input/draft-store";
import type { TranslationParams } from "@/lib/i18n/types";
import type { NoticeType } from "@/lib/agent-session/notice-queue";
import { getSessionViewSnapshot, setSessionViewSnapshot } from "@/lib/agent-session/session-view-cache";
import type { AgentMessage } from "@/lib/types";
import type { SessionRuntime } from "./useSessionRuntime";

interface Options {
  runtime: SessionRuntime;
  setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
  lastReadContextRef: RefObject<ReadContext | null>;
  restoreSubmission: (text: string, images: Array<{ data: string; mimeType: string }> | undefined, targetDraftKey: string | undefined) => void;
  addNotice: (notice: { message: string; type?: NoticeType }) => void;
  translate: (key: string, params?: TranslationParams) => string;
}

export function usePromptDelivery({ runtime, setMessages, lastReadContextRef, restoreSubmission, addNotice, translate }: Options) {
  const { sessionHookMountedRef, promptRunIdRef } = runtime;
  const optimisticUserMessageKeyRef = useRef<string | null>(null);
  // The optimistic bubble itself, set with its key.
  const optimisticUserMessageRef = useRef<AgentMessage | null>(null);
  // The run whose prompt the server is known to have got: one of its events
  // (agent_start, prompt_done, queue_update, its user message) arrived, maybe
  // before its request failed. Later ones clear the unconfirmed record itself.
  const landedPromptRunIdRef = useRef<number | null>(null);
  const unconfirmedSendRef = useRef<UnconfirmedSend | null>(null);

  const markPromptLanded = useCallback(() => {
    landedPromptRunIdRef.current = promptRunIdRef.current;
    if (unconfirmedSendRef.current?.runId === promptRunIdRef.current) unconfirmedSendRef.current = null;
  }, [promptRunIdRef]);

  // A steer or follow-up whose request failed without the server's refusal (the
  // network dropped, a proxy answered) may still have been accepted. Its text
  // goes back to the composer all the same (restoreSubmission merges it in front
  // of anything typed since) and is never sent again on its own; this notice
  // says the send is unconfirmed rather than failed.
  const addUnconfirmedSendNotice = useCallback(() => {
    addNotice({ type: "warning", message: translate("chat.sendUnconfirmed") });
  }, [addNotice, translate]);

  // The text is back in the composer and the prompt is not in the transcript:
  // its bubble goes, from the view and from the session's cached view. A read of
  // a file the prompt never changed keeps the view's messages (the snapshot
  // revision is the same), so it would never drop the bubble itself.
  const dropUnconfirmedBubble = useCallback((pending: UnconfirmedSend) => {
    if (sessionHookMountedRef.current) setMessages((prev) => withoutMessage(prev, pending.bubble));
    const snapshot = getSessionViewSnapshot(pending.sid);
    if (snapshot?.messages.includes(pending.bubble)) {
      setSessionViewSnapshot({ ...snapshot, messages: withoutMessage(snapshot.messages, pending.bubble) });
    }
  }, [sessionHookMountedRef, setMessages]);

  // The server is idle: a session read started after the run settled (unconfirmedSendOutcome())
  // says whether the send arrived. Any of the run's events clears the record first
  // (markPromptLanded()).
  const settleUnconfirmedSend = useCallback((sid: string, runId: number, readSeqBefore: number) => {
    const pending = unconfirmedSendRef.current;
    if (!pending || pending.runId !== runId || pending.sid !== sid) return;
    unconfirmedSendRef.current = null;
    const read = lastReadContextRef.current;
    const reread = read?.sid === sid && read.seq > readSeqBefore ? read : null;
    const outcome = unconfirmedSendOutcome(pending, reread);
    if (outcome === "arrived") return;
    restoreSubmission(pending.message, pending.images, pending.draftKey);
    // A failed read leaves the view stale: the bubble stays with "could not confirm".
    if (reread) dropUnconfirmedBubble(pending);
    addNotice(outcome === "notReceived"
      ? { type: "error", message: translate("chat.sendNotReceived") }
      : { type: "warning", message: translate("chat.sendUnconfirmed") });
  }, [addNotice, dropUnconfirmedBubble, lastReadContextRef, restoreSubmission, translate]);

  // The hook unmounts (a session switch) with a send still unconfirmed: nothing
  // here will settle it, so its text goes back unless one of the run's events
  // cleared the record. With the stream closed, a prompt that did arrive is
  // given back too, without a notice. A fresh composer's goes to its cwd's
  // parked draft: its session has no row and no draft of its own until a
  // prompt reaches it (getRpcSessionInfos()). The cached view loses the bubble:
  // coming back, a read of an unchanged file keeps that view, and a changed
  // one replaces it with the prompt if it did arrive.
  const releaseUnconfirmedSend = useCallback(() => {
    const pending = unconfirmedSendRef.current;
    unconfirmedSendRef.current = null;
    if (!pending) return;
    if (pending.parkedDraftKey) {
      const images = pending.images?.map(({ data, mimeType }) => ({ data, mimeType }));
      restoreDraftSubmission(pending.parkedDraftKey, pending.message, images);
    } else {
      restoreSubmission(pending.message, pending.images, pending.draftKey);
    }
    dropUnconfirmedBubble(pending);
  }, [dropUnconfirmedBubble, restoreSubmission]);
  const releaseUnconfirmedSendRef = useRef(releaseUnconfirmedSend);
  releaseUnconfirmedSendRef.current = releaseUnconfirmedSend;

  return {
    optimisticUserMessageKeyRef, optimisticUserMessageRef, landedPromptRunIdRef, unconfirmedSendRef,
    markPromptLanded, addUnconfirmedSendNotice, settleUnconfirmedSend, releaseUnconfirmedSend, releaseUnconfirmedSendRef,
  };
}
