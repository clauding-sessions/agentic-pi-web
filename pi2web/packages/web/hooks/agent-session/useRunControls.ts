// What the user does to a run under way: Stop, recall the queue, compact, stop a compaction.
// Stop and recall give the queued texts back to the composer, as Esc and Alt+Up do in pi's TUI.
import { useCallback, type RefObject } from "react";
import type { ChatInputHandle } from "@/lib/chat-input/handle";
import { readCompactResult } from "@/lib/agent-session/live-state";
import { sendAgentCommand } from "@/lib/api/agent";
import type { NoticeType } from "@/lib/agent-session/notice-queue";
import type { RunState } from "./useRunState";
import type { SessionRuntime } from "./useSessionRuntime";

/** `clear_queue` and `abort`: queued texts, plus the images of prompts parked behind a compaction. */
type RecalledPrompts = { steering?: string[]; followUp?: string[]; images?: Array<{ data: string; mimeType: string }> };

interface Options {
  runtime: SessionRuntime;
  run: Pick<RunState, "isCompacting" | "setIsCompacting" | "setCompactError" | "setCompactResult" | "setQueuedMessages">;
  composerDraftKey: string | undefined;
  chatInputRef?: RefObject<ChatInputHandle | null>;
  restoreSubmission: (text: string, images: Array<{ data: string; mimeType: string }> | undefined, targetDraftKey: string | undefined) => void;
  loadSession: (sid: string) => Promise<unknown>;
  promoteNewSession: () => void;
  addNotice: (notice: { message: string; type?: NoticeType }) => void;
}

export function useRunControls({ runtime, run, composerDraftKey, chatInputRef, restoreSubmission, loadSession, promoteNewSession, addNotice }: Options) {
  const { sessionIdRef, agentRunningRef, bashRunningRef } = runtime;
  const { isCompacting, setIsCompacting, setCompactError, setCompactResult, setQueuedMessages } = run;

  /** Recall's and Stop's queued texts, and the images of prompts parked behind a compaction, back in the composer. */
  const restoreRecalledPrompts = useCallback((recalled: RecalledPrompts | null | undefined) => {
    const text = [...(recalled?.steering ?? []), ...(recalled?.followUp ?? [])].join("\n\n");
    if (recalled?.images?.length) restoreSubmission(text, recalled.images, composerDraftKey);
    else if (text) chatInputRef?.current?.prependText(text);
  }, [chatInputRef, composerDraftKey, restoreSubmission]);

  const handleAbort = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    // Beside a run, Stop stops the run first, as Esc does in pi's TUI; the command next.
    if (bashRunningRef.current && !agentRunningRef.current) {
      try {
        await sendAgentCommand(sid, { type: "abort_bash" });
      } catch (e) {
        console.error("Failed to abort bash:", e);
      }
      return;
    }
    try {
      // Stop takes the queued messages back for the composer, as Esc does in pi's TUI,
      // with the prompts parked behind a compaction (and their images), as Recall does.
      const recalled = await sendAgentCommand<RecalledPrompts | null>(sid, { type: "abort" });
      // The server's queue_update only reaches us while SSE is connected; clear locally too.
      if (recalled) setQueuedMessages({ steering: [], followUp: [] });
      restoreRecalledPrompts(recalled);
    } catch (e) {
      console.error("Failed to abort:", e);
    }
  }, [agentRunningRef, bashRunningRef, restoreRecalledPrompts, sessionIdRef, setQueuedMessages]);

  const handleRecallQueue = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      const result = await sendAgentCommand<RecalledPrompts>(sid, { type: "clear_queue" });
      // clearQueue also emits an empty queue_update, but that only reaches us
      // while SSE is connected — clear locally so idle recalls update the UI.
      setQueuedMessages({ steering: [], followUp: [] });
      restoreRecalledPrompts(result);
    } catch (e) {
      console.error("Failed to recall queued messages:", e);
      addNotice({ type: "error", message: "Failed to recall queued messages" });
    }
  }, [addNotice, restoreRecalledPrompts, sessionIdRef, setQueuedMessages]);

  /**
   * Manual compaction (the Compact button and `/compact`). Never awaited by a
   * caller that holds the composer: the compact POST is blocking and lasts the
   * whole compaction, and `runBuiltinCommand` keeps the composer's fieldset
   * disabled until the command resolves. The compaction reports itself — the
   * Compacting status, Stop compaction, the result banner and its error.
   * Resolves false when the compaction failed.
   */
  const handleCompact = useCallback(async (customInstructions?: string): Promise<boolean> => {
    const sid = sessionIdRef.current;
    if (!sid || isCompacting) return true;
    setIsCompacting(true);
    setCompactError(null);
    setCompactResult(null);
    try {
      const result = await sendAgentCommand(sid, {
        type: "compact",
        ...(customInstructions ? { customInstructions } : {}),
      });
      setCompactResult(readCompactResult(result, "manual"));
      // Keep the composer mounted: a loading screen would discard its focus
      // and selection while the user is writing the next prompt.
      if (await loadSession(sid)) promoteNewSession();
      return true;
    } catch (e) {
      setCompactError(e instanceof Error ? e.message : String(e));
      setCompactResult(null);
      return false;
    } finally {
      setIsCompacting(false);
    }
  }, [isCompacting, loadSession, promoteNewSession, sessionIdRef, setCompactError, setCompactResult, setIsCompacting]);

  // The banner otherwise stays until the next compaction, e.g. "Nothing to compact".
  const dismissCompactError = useCallback(() => setCompactError(null), [setCompactError]);

  const handleAbortCompaction = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "abort_compaction" });
    } catch (e) {
      console.error("Failed to abort compaction:", e);
    }
  }, [sessionIdRef]);

  return { handleAbort, handleRecallQueue, handleCompact, dismissCompactError, handleAbortCompaction };
}
