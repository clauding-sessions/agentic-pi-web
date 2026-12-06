// How a run (or a `!` command) is seen to end when the stream cannot say so: a command's prompt
// that runs no agent, events missed while the stream was down, a page that comes back. The
// server's state settles the run through the same path as its own events, and only once.
import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { AgentEndInfo } from "@/lib/agent-session/agent-session-types";
import { normalizeQueuedMessages } from "@/lib/agent-session/live-state";
import { readAgentState, readAgentStatus, type AgentStateResponse } from "@/lib/api/agent";
import { ApiError } from "@/lib/api/http";
import { runStatePhase } from "@/lib/agent-session/chat-phase-label";
import { delay } from "@/lib/delay";
import type { ExtensionStatusItem, ExtensionWidgetItem } from "@/lib/extensions/extension-ui-types";
import type { RunState } from "./useRunState";
import type { SessionRuntime } from "./useSessionRuntime";

const PROMPT_SETTLE_INITIAL_DELAY_MS = 800;
export const PROMPT_SETTLE_POLL_MS = 600;
const PROMPT_SETTLE_MAX_MS = 20_000;
const AGENT_STATE_RECONCILE_MS = 15_000;
const BASH_STATE_RECONCILE_MS = 1_000;

interface Options {
  runtime: SessionRuntime;
  run: Pick<RunState, "agentRunning" | "setAgentRunning" | "setAgentPhase" | "dispatch" | "settleUiStage" | "setBashRunning" | "setPendingBash" | "setIsCompacting" | "setAutoCompactionEnabled" | "setQueuedMessages">;
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean) => Promise<unknown>;
  sessionReadSeqRef: RefObject<number>;
  loadTools: (sid: string) => Promise<unknown>;
  refreshSandbox: (sid: string) => Promise<void>;
  delivery: {
    optimisticUserMessageKeyRef: RefObject<string | null>;
    settleUnconfirmedSend: (sid: string, runId: number, readSeqBefore: number) => void;
  };
  scheduleEventStreamClose: (sid: string) => void;
  syncLiveModel: (state?: AgentStateResponse) => void;
  usage: {
    contextUsageRequestIdRef: RefObject<number>;
    applyLiveUsage: (state: AgentStateResponse | undefined, sid: string, runId: number, requestId: number) => void;
  };
  setSystemPrompt: (prompt: string | null) => void;
  setExtensionStatuses: (statuses: ExtensionStatusItem[]) => void;
  setExtensionWidgets: (widgets: ExtensionWidgetItem[]) => void;
  onAgentEnd?: (end: AgentEndInfo) => void;
}

export function useRunSettlement({
  runtime, run, loadSession, sessionReadSeqRef, loadTools, refreshSandbox, delivery, scheduleEventStreamClose, syncLiveModel, usage,
  setSystemPrompt, setExtensionStatuses, setExtensionWidgets, onAgentEnd,
}: Options) {
  const { sessionIdRef, sessionHookMountedRef, agentRunningRef, sdkAgentActiveRef, rpcPromptPendingRef, bashRunningRef, promptRunIdRef } = runtime;
  const {
    agentRunning, setAgentRunning, setAgentPhase, dispatch, settleUiStage, setBashRunning, setPendingBash,
    setIsCompacting, setAutoCompactionEnabled, setQueuedMessages,
  } = run;
  const { optimisticUserMessageKeyRef, settleUnconfirmedSend } = delivery;
  const { contextUsageRequestIdRef, applyLiveUsage } = usage;
  const notifiedPromptRunIdRef = useRef(-1);
  const bashRecoveryIdRef = useRef(0);

  const notifyPromptStage = useCallback((runId: number, aborted = false, subagentsActive = false) => {
    if (notifiedPromptRunIdRef.current === runId) return false;
    notifiedPromptRunIdRef.current = runId;
    onAgentEnd?.({ sessionId: sessionIdRef.current, aborted, ...(subagentsActive ? { subagentsActive } : {}) });
    return true;
  }, [onAgentEnd, sessionIdRef]);

  const finishPromptWithoutStream = useCallback(async (sid: string | null = sessionIdRef.current, runId = promptRunIdRef.current) => {
    // Bail out before loadSession too: a stale finish for a previous run
    // must not overwrite the messages of the run currently streaming.
    if (promptRunIdRef.current !== runId) return;
    const readSeqBefore = sessionReadSeqRef.current;
    // loadSession reports its own failures; a newer run meanwhile makes this finish stale.
    if (sid) await loadSession(sid);
    if (promptRunIdRef.current !== runId) return;
    // The server is idle: an unconfirmed send of this run either is in the
    // read just made or never arrived.
    if (sid) settleUnconfirmedSend(sid, runId, readSeqBefore);
    const promptWasPending = rpcPromptPendingRef.current;
    const agentWasActive = sdkAgentActiveRef.current;
    rpcPromptPendingRef.current = false;
    sdkAgentActiveRef.current = false;
    optimisticUserMessageKeyRef.current = null;
    const wasRunning = settleUiStage();
    if (promptWasPending) {
      notifyPromptStage(runId);
    } else if (agentWasActive && wasRunning) {
      onAgentEnd?.({ sessionId: sessionIdRef.current, aborted: false });
    }
    if (sid) scheduleEventStreamClose(sid);
  }, [
    loadSession, notifyPromptStage, onAgentEnd, optimisticUserMessageKeyRef, promptRunIdRef, rpcPromptPendingRef, scheduleEventStreamClose,
    sdkAgentActiveRef, sessionIdRef, sessionReadSeqRef, settleUiStage, settleUnconfirmedSend,
  ]);

  const waitForPromptSettlement = useCallback(async (sid: string, runId?: number) => {
    await delay(PROMPT_SETTLE_INITIAL_DELAY_MS);
    const startedAt = Date.now();

    while (agentRunningRef.current && Date.now() - startedAt < PROMPT_SETTLE_MAX_MS) {
      if (runId !== undefined && promptRunIdRef.current !== runId) return;
      try {
        const data = await readAgentStatus(sid).catch((error: unknown) => {
          if (error instanceof ApiError) return null;
          throw error;
        });
        if (data) {
          const state = data.state;
          syncLiveModel(state);
          if (!data.running || !state || (!state.isStreaming && !state.isPromptRunning)) {
            await finishPromptWithoutStream(sid, runId);
            return;
          }
        }
      } catch {
        // SSE remains the primary completion path.
      }
      await delay(PROMPT_SETTLE_POLL_MS);
    }
  }, [agentRunningRef, finishPromptWithoutStream, promptRunIdRef, syncLiveModel]);

  const waitForBashSettlement = useCallback(async (sid: string) => {
    const recoveryId = bashRecoveryIdRef.current + 1;
    bashRecoveryIdRef.current = recoveryId;

    while (
      bashRunningRef.current
      && bashRecoveryIdRef.current === recoveryId
      && sessionIdRef.current === sid
    ) {
      await delay(BASH_STATE_RECONCILE_MS);
      try {
        const data = await readAgentStatus(sid).catch((error: unknown) => {
          if (error instanceof ApiError) return null;
          throw error;
        });
        if (!data) continue;
        syncLiveModel(data.state);
        if (data.state?.isBashRunning) continue;

        await loadSession(sid);
        if (bashRecoveryIdRef.current !== recoveryId || sessionIdRef.current !== sid) return;
        bashRunningRef.current = false;
        setBashRunning(false);
        setPendingBash(null);
        return;
      } catch {
        // Keep polling while the page is mounted; network recovery is transparent.
      }
    }
  }, [bashRunningRef, loadSession, sessionIdRef, setBashRunning, setPendingBash, syncLiveModel]);

  // Reconcile client streaming state with the server. When SSE events are
  // missed (network drop, mobile tab backgrounded, half-open connection),
  // agent_end never arrives and the UI stays in streaming state forever.
  // If the server reports idle while we still think it's running, finish
  // through the same settlement path used by non-streaming prompts.
  const reconcileAgentState = useCallback(async (sid: string) => {
    if (!agentRunningRef.current || sessionIdRef.current !== sid) return;
    const runId = promptRunIdRef.current;
    const usageRequestId = ++contextUsageRequestIdRef.current;
    try {
      const data = await readAgentStatus(sid);
      // A slow response can straddle a run boundary (previous run finished
      // and the user already started the next one while this request was in
      // flight) — everything in it is stale, drop it.
      if (sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return;
      const state = data.state;
      applyLiveUsage(state, sid, runId, usageRequestId);
      syncLiveModel(state);
      // Mirror compaction state unconditionally: a missed compaction_end
      // would otherwise leave the "Stop compaction" UI stuck. No state
      // (wrapper destroyed) means nothing is compacting.
      setIsCompacting(state?.isCompacting ?? false);
      setAutoCompactionEnabled(state?.autoCompactionEnabled ?? true);
      setQueuedMessages(normalizeQueuedMessages(state?.queuedMessages));
      const busy = data.running && state
        && (state.isStreaming || state.isPromptRunning || state.isCompacting);
      if (busy) {
        sdkAgentActiveRef.current = Boolean(state.isStreaming);
        rpcPromptPendingRef.current = Boolean(state.isPromptRunning);
        return;
      }
      if (!agentRunningRef.current) return;
      if (state) {
        if (state.extensionStatuses !== undefined) setExtensionStatuses(state.extensionStatuses ?? []);
        if (state.extensionWidgets !== undefined) setExtensionWidgets(state.extensionWidgets ?? []);
        // The poll leaves the prompt out: read the one the run ended with once, as agent_end does.
        readAgentState(sid)
          .then((d) => {
            if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return;
            if (d.state?.systemPrompt !== undefined) setSystemPrompt(d.state.systemPrompt ?? null);
          })
          .catch(() => {});
      }
      await finishPromptWithoutStream(sid, runId);
    } catch {
      // Network still down — the next poll / visibility / online tick retries.
    }
  }, [
    agentRunningRef, applyLiveUsage, contextUsageRequestIdRef, finishPromptWithoutStream, promptRunIdRef, rpcPromptPendingRef, sdkAgentActiveRef,
    sessionHookMountedRef, sessionIdRef, setAutoCompactionEnabled, setExtensionStatuses, setExtensionWidgets, setIsCompacting, setQueuedMessages,
    setSystemPrompt, syncLiveModel,
  ]);

  // Recovery net for missed SSE events: while the agent is running, verify
  // against the server periodically and whenever the tab returns to the
  // foreground or the network comes back.
  useEffect(() => {
    if (!agentRunning) return;
    const reconcile = () => {
      // Read the ref on every tick: for brand-new sessions the id is
      // assigned only after ensure_session returns.
      const sid = sessionIdRef.current;
      if (sid) void reconcileAgentState(sid);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") reconcile();
    };
    const interval = setInterval(reconcile, AGENT_STATE_RECONCILE_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", reconcile);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", reconcile);
    };
  }, [agentRunning, reconcileAgentState, sessionIdRef]);

  useEffect(() => {
    agentRunningRef.current = agentRunning;
  }, [agentRunning, agentRunningRef]);

  // What a session read with its state (`loadSession(…, includeState)`) says is
  // under way on the server: a run or command, a `!` command, a compaction. The
  // mount and a hidden page's return show it the same way.
  const applyLoadedAgentState = useCallback((sid: string, loadedAgentState: unknown) => {
    const agentState = loadedAgentState as { running: boolean; state?: AgentStateResponse } | null;
    if (agentState?.running) {
      loadTools(sid);
      void refreshSandbox(sid);
      if (agentState.state?.isStreaming || agentState.state?.isPromptRunning) {
        sdkAgentActiveRef.current = Boolean(agentState.state.isStreaming);
        rpcPromptPendingRef.current = Boolean(agentState.state.isPromptRunning);
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase((prev) => runStatePhase(prev, agentState.state?.isStreaming === true));
        dispatch({ type: "resume" });
        if (!agentState.state.isStreaming && agentState.state.isPromptRunning) {
          void waitForPromptSettlement(sid);
        }
      }
      if (agentState.state?.isBashRunning) {
        bashRunningRef.current = true;
        setBashRunning(true);
        void waitForBashSettlement(sid);
      }
    }
    if (agentState?.state) {
      if (agentState.state.isCompacting !== undefined) setIsCompacting(agentState.state.isCompacting);
      if (agentState.state.systemPrompt !== undefined) setSystemPrompt(agentState.state.systemPrompt ?? null);
      if (agentState.state.extensionStatuses !== undefined) setExtensionStatuses(agentState.state.extensionStatuses ?? []);
      if (agentState.state.extensionWidgets !== undefined) setExtensionWidgets(agentState.state.extensionWidgets ?? []);
      if (agentState.state.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(agentState.state.queuedMessages));
    }
  }, [
    agentRunningRef, bashRunningRef, dispatch, loadTools, refreshSandbox, rpcPromptPendingRef, sdkAgentActiveRef, setAgentPhase, setAgentRunning,
    setBashRunning, setExtensionStatuses, setExtensionWidgets, setIsCompacting, setQueuedMessages, setSystemPrompt, waitForBashSettlement,
    waitForPromptSettlement,
  ]);

  return {
    bashRecoveryIdRef, notifyPromptStage, finishPromptWithoutStream, waitForPromptSettlement, reconcileAgentState, applyLoadedAgentState,
  };
}
