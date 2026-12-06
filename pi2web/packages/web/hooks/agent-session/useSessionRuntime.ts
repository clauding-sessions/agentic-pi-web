// The refs every part of the chat's controller reads: which session it drives, whether it is
// still mounted, and what runs there. Callbacks and timers read them when they fire, so a
// reply that lands late sees the session as it is then, not as it was when it was asked.
import { useRef, type RefObject } from "react";

export interface SessionRuntime {
  /** The session this view drives; a fresh composer's is set once ensure_session answers. */
  sessionIdRef: RefObject<string | null>;
  /** The selected session (the `session` prop); null for a fresh composer. */
  sessionPropIdRef: RefObject<string | null>;
  sessionHookMountedRef: RefObject<boolean>;
  /** A session an extension's `ctx.shutdown()` ended: nothing reconnects to it. */
  endedSessionRef: RefObject<string | null>;
  agentRunningRef: RefObject<boolean>;
  /** pi's agent streams a turn (agent_start until agent_settled). */
  sdkAgentActiveRef: RefObject<boolean>;
  /** The prompt request of a run is still under way (until prompt_done). */
  rpcPromptPendingRef: RefObject<boolean>;
  bashRunningRef: RefObject<boolean>;
  /** Moves on with every send: a reply for an older run is stale. */
  promptRunIdRef: RefObject<number>;
}

export function useSessionRuntime(sessionId: string | null): SessionRuntime {
  const sessionIdRef = useRef<string | null>(sessionId);
  const sessionPropIdRef = useRef<string | null>(sessionId);
  const sessionHookMountedRef = useRef(true);
  const endedSessionRef = useRef<string | null>(null);
  const agentRunningRef = useRef(false);
  const sdkAgentActiveRef = useRef(false);
  const rpcPromptPendingRef = useRef(false);
  const bashRunningRef = useRef(false);
  const promptRunIdRef = useRef(0);
  sessionPropIdRef.current = sessionId;
  return {
    sessionIdRef, sessionPropIdRef, sessionHookMountedRef, endedSessionRef,
    agentRunningRef, sdkAgentActiveRef, rpcPromptPendingRef, bashRunningRef, promptRunIdRef,
  };
}
