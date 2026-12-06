// The session's agent event stream: one connection for the hook's life, kept open for the selected
// session, for a run and for a grace after it; and the stream a fresh composer holds while
// session_start may show a dialog.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { openAgentEvents, readAgentStatus, type AgentStateResponse } from "@/lib/api/agent";
import { AgentEventConnection } from "@/lib/agent-session/agent-event-connection";
import { AGENT_EVENT_HEARTBEAT_MS, type AgentEventLike } from "@/lib/agent-session/agent-event-wire";
import { runStatePhase } from "@/lib/agent-session/chat-phase-label";
import type { DebugStreamCloseReason } from "@/lib/debug/debug-types";
import { pageId, trackEventSource } from "@/lib/debug/page-debug";
import type { RunState } from "./useRunState";
import { PROMPT_SETTLE_POLL_MS } from "./useRunSettlement";
import type { SessionRuntime } from "./useSessionRuntime";

const EVENT_STREAM_IDLE_GRACE_MS = 30_000;
const EVENT_STREAM_READY_TIMEOUT_MS = 60_000;
const EVENT_STREAM_RECONNECT_DELAY_MS = 1_000;
// A ready stream silent for two and a half heartbeats is dead (AgentEventConnection reconnects).
const EVENT_STREAM_STALE_MS = AGENT_EVENT_HEARTBEAT_MS * 2.5;

interface Options {
  runtime: SessionRuntime;
  sessionId: string | undefined;
  run: Pick<RunState, "setAgentRunning" | "setAgentPhase" | "setIsCompacting">;
  /** Open extension dialogs and custom views: a fresh composer's stream stays while one shows. */
  extensionUiCountRef: RefObject<number>;
  syncLiveModel: (state?: AgentStateResponse) => void;
}

export function useAgentEventStream({ runtime, sessionId, run, extensionUiCountRef, syncLiveModel }: Options) {
  const {
    sessionIdRef, sessionPropIdRef, sessionHookMountedRef, endedSessionRef,
    agentRunningRef, sdkAgentActiveRef, rpcPromptPendingRef, bashRunningRef,
  } = runtime;
  const { setAgentRunning, setAgentPhase, setIsCompacting } = run;
  const eventStreamGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventStreamGraceGenerationRef = useRef(0);
  const eventStreamGraceActiveRef = useRef(false);
  const eventStreamGraceDueAtRef = useRef<number | null>(null);
  // True while a hidden page has let go of the selected session's idle stream
  // (HTTP/1.1 allows a browser six connections per origin, shared by its tabs).
  const eventStreamReleasedRef = useRef(false);
  const handleAgentEventRef = useRef<((event: AgentEventLike) => void) | null>(null);

  // Whether the page wants the stream of `sid` open: the connection asks it
  // before each (re)connect, the debug reader to show it.
  const wantsEventStream = useCallback((sid: string) => (
    sessionHookMountedRef.current
    && endedSessionRef.current !== sid
    && sessionIdRef.current === sid
    && (
      agentRunningRef.current
      || eventStreamGraceActiveRef.current
      || (sessionPropIdRef.current === sid && !eventStreamReleasedRef.current)
    )
  ), [agentRunningRef, endedSessionRef, sessionHookMountedRef, sessionIdRef, sessionPropIdRef]);

  // One connection for the hook's life; what it calls reads refs, so the first render's callbacks stay right.
  const [eventConnection] = useState(() => new AgentEventConnection({
    createSource: (sid) => trackEventSource(
      "agent",
      openAgentEvents(sid, pageId()),
      sid,
    ),
    onEvent: (event) => handleAgentEventRef.current?.(event as AgentEventLike),
    shouldMaintain: wantsEventStream,
    readinessTimeoutMs: EVENT_STREAM_READY_TIMEOUT_MS,
    reconnectDelayMs: EVENT_STREAM_RECONNECT_DELAY_MS,
    staleAfterMs: EVENT_STREAM_STALE_MS,
    onUnexpectedError: (error) => {
      console.error("Failed to maintain the agent event stream:", error);
    },
  }));

  const cancelEventStreamGrace = useCallback(() => {
    eventStreamGraceGenerationRef.current += 1;
    eventStreamGraceActiveRef.current = false;
    eventStreamGraceDueAtRef.current = null;
    if (eventStreamGraceTimerRef.current) {
      clearTimeout(eventStreamGraceTimerRef.current);
      eventStreamGraceTimerRef.current = null;
    }
  }, []);

  // `reason` only labels the close for the debug panel.
  const closeEvents = useCallback((reason?: DebugStreamCloseReason) => {
    eventConnection.close(reason);
  }, [eventConnection]);

  const ensureEventsConnected = useCallback((sid: string) => (
    eventConnection.ensureConnected(sid)
  ), [eventConnection]);

  const maintainEventsConnected = useCallback((sid: string) => {
    eventConnection.maintain(sid);
  }, [eventConnection]);

  // Keep the selected session's stream open even while its agent is idle. The
  // session itself stays alive on the page's lease renewals (useSessionLease),
  // which stop if the browser disappears.
  useEffect(() => {
    const sid = sessionId;
    if (!sid) return;
    // React Strict Mode re-runs every effect after a simulated unmount, in
    // declaration order. The mount-only effect (useSessionMount) flips this ref
    // to false in its cleanup and only restores it when it re-runs *after* this
    // one, so without re-asserting it here shouldMaintain() refuses the
    // connection and the selected session never opens its event stream.
    sessionHookMountedRef.current = true;
    eventStreamReleasedRef.current = false;
    maintainEventsConnected(sid);
    return () => {
      if (runtime.sessionIdRef.current === sid) eventConnection.close("deselected");
    };
  }, [eventConnection, maintainEventsConnected, runtime.sessionIdRef, sessionHookMountedRef, sessionId]);

  const scheduleEventStreamClose = useCallback((sid: string) => {
    if (sessionPropIdRef.current === sid) {
      cancelEventStreamGrace();
      return;
    }
    cancelEventStreamGrace();
    eventStreamGraceActiveRef.current = true;
    const generation = eventStreamGraceGenerationRef.current;

    const checkServerIdle = async () => {
      if (
        generation !== eventStreamGraceGenerationRef.current
        || sessionIdRef.current !== sid
        || !eventStreamGraceActiveRef.current
      ) return;

      try {
        const data = await readAgentStatus(sid);
        if (
          generation !== eventStreamGraceGenerationRef.current
          || sessionIdRef.current !== sid
          || !eventStreamGraceActiveRef.current
        ) return;

        const state = data.state;
        syncLiveModel(state);
        const promptActive = Boolean(data.running && state && (state.isStreaming || state.isPromptRunning));
        if (promptActive) {
          eventStreamGraceActiveRef.current = false;
          eventStreamGraceTimerRef.current = null;
          eventStreamGraceDueAtRef.current = null;
          sdkAgentActiveRef.current = Boolean(state?.isStreaming);
          rpcPromptPendingRef.current = Boolean(state?.isPromptRunning);
          agentRunningRef.current = true;
          setAgentRunning(true);
          setAgentPhase((prev) => runStatePhase(prev, Boolean(state?.isStreaming)));
          return;
        }

        if (data.running && state?.isCompacting) {
          setIsCompacting(true);
          eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), PROMPT_SETTLE_POLL_MS);
          eventStreamGraceDueAtRef.current = Date.now() + PROMPT_SETTLE_POLL_MS;
          return;
        }

        eventStreamGraceActiveRef.current = false;
        eventStreamGraceTimerRef.current = null;
        eventStreamGraceDueAtRef.current = null;
        closeEvents("grace_end");
      } catch {
        // Keep the stream alive while state cannot be verified.
        if (
          generation !== eventStreamGraceGenerationRef.current
          || sessionIdRef.current !== sid
          || !eventStreamGraceActiveRef.current
        ) return;
        eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), PROMPT_SETTLE_POLL_MS);
        eventStreamGraceDueAtRef.current = Date.now() + PROMPT_SETTLE_POLL_MS;
      }
    };

    eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), EVENT_STREAM_IDLE_GRACE_MS);
    eventStreamGraceDueAtRef.current = Date.now() + EVENT_STREAM_IDLE_GRACE_MS;
  }, [agentRunningRef, cancelEventStreamGrace, closeEvents, rpcPromptPendingRef, sdkAgentActiveRef, sessionIdRef, sessionPropIdRef, setAgentPhase, setAgentRunning, setIsCompacting, syncLiveModel]);

  // An extension's session_start may wait on a dialog, which only the event stream shows (#1678),
  // and get_commands waits for session_start. A fresh composer has no stream (a prompt and a `!`
  // command open one themselves), so it holds one while the request is out, and lets go of it
  // after, as before, unless something in the page still needs it. A selected session keeps its own.
  const withSessionStartStream = useCallback(async <T,>(sid: string, request: () => Promise<T>): Promise<T> => {
    const fresh = sessionPropIdRef.current === null && sessionHookMountedRef.current;
    if (fresh) void eventConnection.ensureConnected(sid).catch(() => {});
    try {
      return await request();
    } finally {
      if (
        fresh
        && sessionPropIdRef.current === null
        && sessionIdRef.current === sid
        && extensionUiCountRef.current === 0
        && !agentRunningRef.current
        && !bashRunningRef.current
      ) {
        eventConnection.close("grace_end");
      }
    }
  }, [agentRunningRef, bashRunningRef, eventConnection, extensionUiCountRef, sessionHookMountedRef, sessionIdRef, sessionPropIdRef]);

  return {
    eventConnection, handleAgentEventRef, wantsEventStream, eventStreamReleasedRef, eventStreamGraceDueAtRef,
    cancelEventStreamGrace, closeEvents, ensureEventsConnected, maintainEventsConnected, scheduleEventStreamClose, withSessionStartStream,
  };
}

export type AgentEventStream = ReturnType<typeof useAgentEventStream>;
