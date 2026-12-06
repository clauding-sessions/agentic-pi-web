// A `!` command from the composer: its card while it runs (and, beside a run, until pi writes
// its result once the run ends), the output it streams, and what it gives back on failure.
import { useCallback, useEffect, type RefObject } from "react";
import type { PendingBash } from "@/lib/agent-session/agent-session-types";
import { AgentCommandError, EXTENSION_REPORTED_CODE, sendAgentCommand } from "@/lib/api/agent";
import type { NoticeType } from "@/lib/agent-session/notice-queue";
import type { RunState } from "./useRunState";
import type { SessionRuntime } from "./useSessionRuntime";

interface Options {
  runtime: SessionRuntime;
  sessionId: string | undefined;
  composerDraftKey: string | undefined;
  run: Pick<RunState, "agentRunning" | "pendingBash" | "setPendingBash" | "setBashRunning" | "deferredBashReadSeqRef">;
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean, options?: { force?: boolean }) => Promise<unknown>;
  sessionReadSeqRef: RefObject<number>;
  newSession: {
    ensureNewSession: () => Promise<string | null>;
    promoteNewSession: (messageCount?: number, firstMessage?: string) => void;
    restoreSubmission: (text: string, images: undefined, targetDraftKey: string | undefined) => void;
  };
  ensureEventsConnected: (sid: string) => Promise<void>;
  idleReads: {
    idleReadAfterBashRef: RefObject<string | null>;
    idleMessageReadsRef: RefObject<((sid: string) => void) | null>;
  };
  addNotice: (notice: { message: string; type?: NoticeType }) => void;
}

export function useBashCommand({
  runtime, sessionId, composerDraftKey, run, loadSession, sessionReadSeqRef, newSession, ensureEventsConnected, idleReads, addNotice,
}: Options) {
  const { sessionIdRef, agentRunningRef, bashRunningRef } = runtime;
  const { agentRunning, pendingBash, setPendingBash, setBashRunning, deferredBashReadSeqRef } = run;
  const { ensureNewSession, promoteNewSession, restoreSubmission } = newSession;
  const { idleReadAfterBashRef, idleMessageReadsRef } = idleReads;

  const executeBash = useCallback(async (command: string, excludeFromContext: boolean) => {
    if (bashRunningRef.current) return;
    const inputText = `${excludeFromContext ? "!!" : "!"}${command}`;
    bashRunningRef.current = true;
    const startedAt = Date.now();
    setPendingBash({ command, excludeFromContext, startedAt });
    setBashRunning(true);
    let deferred: PendingBash | null = null;
    try {
      const sid = sessionIdRef.current ?? sessionId ?? await ensureNewSession();
      if (!sid) throw new Error("Unable to create a session for the shell command");
      // A `user_bash` handler's dialog (ctx.ui.confirm…) reaches the page only
      // through the stream, which a fresh composer has not opened yet. The
      // output streams through it too; without one it comes at the end.
      await ensureEventsConnected(sid).catch(() => {});
      const result = await sendAgentCommand<PendingBash["result"]>(sid, {
        type: "bash",
        command,
        excludeFromContext,
      });
      if (agentRunningRef.current && result) {
        // pi writes it once the run ends; the card shows the output until then.
        deferred = { command, excludeFromContext, startedAt, result };
        // Only a read started after this one may take the card away.
        deferredBashReadSeqRef.current = sessionReadSeqRef.current;
      } else {
        await loadSession(sid);
        promoteNewSession(1, inputText);
      }
    } catch (e) {
      console.error("Failed to execute shell command:", e);
      // A handler's error showed already, as the runner's extension_error.
      if (!(e instanceof AgentCommandError && e.code === EXTENSION_REPORTED_CODE)) {
        addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      }
      restoreSubmission(inputText, undefined, composerDraftKey);
    } finally {
      bashRunningRef.current = false;
      setPendingBash(deferred);
      setBashRunning(false);
      const idleRead = idleReadAfterBashRef.current;
      idleReadAfterBashRef.current = null;
      if (idleRead) idleMessageReadsRef.current?.(idleRead);
    }
  }, [
    addNotice, agentRunningRef, bashRunningRef, composerDraftKey, deferredBashReadSeqRef, ensureEventsConnected, ensureNewSession, idleMessageReadsRef,
    idleReadAfterBashRef, loadSession, promoteNewSession, restoreSubmission, sessionId, sessionIdRef, sessionReadSeqRef, setBashRunning, setPendingBash,
  ]);

  // A `!` result held for the run's end (`PendingBash.result`): pi wrote it before the run
  // settled, so a read started now has it and the card goes (`afterRun`). A fresh read:
  // prompt_done and finishPromptWithoutStream() read before they settle, and any read
  // would join the one agent_end started while the run went on.
  const heldBashResult = pendingBash?.result;
  useEffect(() => {
    if (agentRunning || !heldBashResult) return;
    const sid = sessionIdRef.current;
    if (sid) void loadSession(sid, false, false, { force: true });
  }, [agentRunning, heldBashResult, loadSession, sessionIdRef]);

  return { executeBash };
}
