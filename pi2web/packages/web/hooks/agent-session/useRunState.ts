// What runs in the session now, as the chat shows it: a run and its phase, the streamed reply,
// running tool calls, a `!` command, a compaction, the retry banner, the queue.
import { useCallback, useEffect, useRef, useState } from "react";
import type { CompactResultInfo, PendingBash, QueuedMessages } from "@/lib/agent-session/agent-session-types";
import type { AgentPhase } from "@/lib/agent-session/chat-phase-label";
import { createStreamingStore } from "@/lib/transcript/streaming-message";
import { NO_TOOL_CLOCKS, type ToolClocks } from "@/lib/tools/tool-clock";
import type { ToolResultMessage } from "@/lib/types";
import type { SessionRuntime } from "./useSessionRuntime";

export function useRunState({ agentRunningRef }: Pick<SessionRuntime, "agentRunningRef">) {
  const [activeToolResults, setActiveToolResults] = useState<Map<string, ToolResultMessage>>(new Map());
  // Running tool calls' clocks, on `performance.now()` (lib/tools/tool-clock.ts).
  const [toolClocks, setToolClocks] = useState<ToolClocks>(NO_TOOL_CLOCKS);
  // Outside React state: a streamed chunk must not re-render the whole chat (see StreamingStore).
  const [streamingStore] = useState(createStreamingStore);
  const dispatch = streamingStore.dispatch;
  const [agentRunning, setAgentRunning] = useState(false);
  const [bashRunning, setBashRunning] = useState(false);
  const [pendingBash, setPendingBash] = useState<PendingBash | null>(null);
  const [retryInfo, setRetryInfo] = useState<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>(null);
  const [isCompacting, setIsCompacting] = useState(false);
  const [autoCompactionEnabled, setAutoCompactionEnabled] = useState(true);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [compactResult, setCompactResult] = useState<CompactResultInfo | null>(null);
  const [agentPhase, setAgentPhase] = useState<AgentPhase>(null);
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessages>({ steering: [], followUp: [] });
  const isCompactingRef = useRef(false);
  isCompactingRef.current = isCompacting;
  /** The session read under way when a `!` result was held for the run's end (`PendingBash`). */
  const deferredBashReadSeqRef = useRef(0);

  const settleUiStage = useCallback(() => {
    const wasRunning = agentRunningRef.current;
    agentRunningRef.current = false;
    setAgentRunning(false);
    setAgentPhase(null);
    setRetryInfo(null);
    setActiveToolResults(new Map());
    setToolClocks(NO_TOOL_CLOCKS);
    dispatch({ type: "end" });
    return wasRunning;
  }, [agentRunningRef, dispatch]);

  useEffect(() => {
    if (!compactResult) return;
    const t = setTimeout(() => setCompactResult(null), 6000);
    return () => clearTimeout(t);
  }, [compactResult]);

  return {
    activeToolResults, setActiveToolResults, toolClocks, setToolClocks, streamingStore, dispatch,
    agentRunning, setAgentRunning, bashRunning, setBashRunning, pendingBash, setPendingBash, deferredBashReadSeqRef,
    retryInfo, setRetryInfo, isCompacting, setIsCompacting, isCompactingRef, autoCompactionEnabled, setAutoCompactionEnabled,
    compactError, setCompactError, compactResult, setCompactResult, agentPhase, setAgentPhase, queuedMessages, setQueuedMessages,
    settleUiStage,
  };
}

export type RunState = ReturnType<typeof useRunState>;
