// The selected session's lease: renewals that keep its runtime alive while the page shows it, a
// hidden page letting go of its idle event stream (#1283), and opening that stream again.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  canReleaseHiddenEventStream,
  SESSION_LEASE_TIMEOUT_MS,
  sessionLeaseShowsActivity,
  type SessionLeaseReply,
} from "@/lib/agent-session/agent-event-connection";
import { renewSessionLease } from "@/lib/api/agent";
import type { DebugClientLease, DebugClientSession, DebugStreamCloseReason } from "@/lib/debug/debug-types";
import { HIDDEN_PAGE_GRACE_MS } from "@/hooks/usePageHidden";
import type { SessionRuntime } from "./useSessionRuntime";

export const SESSION_LEASE_RENEW_INTERVAL_MS = 30_000;
type SessionLeaseOutcome = SessionLeaseReply | "unanswered" | null;

interface Options {
  runtime: SessionRuntime;
  sessionId: string | undefined;
  /** Nothing in the page needs the stream: no run, `!` command, compaction or extension dialog. */
  eventStreamIdle: boolean;
  stream: {
    eventStreamReleasedRef: { current: boolean };
    closeEvents: (reason?: DebugStreamCloseReason) => void;
    maintainEventsConnected: (sid: string) => void;
  };
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean) => Promise<unknown>;
  applyLoadedAgentState: (sid: string, loadedAgentState: unknown) => void;
}

export function useSessionLease({ runtime, sessionId, eventStreamIdle, stream, loadSession, applyLoadedAgentState }: Options) {
  const { sessionIdRef, sessionPropIdRef, sessionHookMountedRef, endedSessionRef, agentRunningRef, bashRunningRef } = runtime;
  const { eventStreamReleasedRef, closeEvents, maintainEventsConnected } = stream;
  // Moves on each time a released stream is opened again, so the release
  // effect arms its grace anew for a page still hidden.
  const [eventStreamReattachCount, setEventStreamReattachCount] = useState(0);
  // The lease request in flight: the renewal tick and the release check share it.
  const leaseRequestRef = useRef<{ sid: string; promise: Promise<SessionLeaseOutcome> } | null>(null);
  const reattachEventStreamRef = useRef<(sid: string, reason: "visible" | "activity") => void>(() => {});
  // What the debug panel reads (useDebugSnapshotReader): written beside the
  // timers and requests they describe, read by nothing that decides anything.
  const leaseDebugRef = useRef<Pick<DebugClientLease, "renewStartedAt" | "inFlightSince" | "requests" | "unanswered" | "errors" | "last">>({
    renewStartedAt: null, inFlightSince: null, requests: 0, unanswered: 0, errors: 0, last: null,
  });
  const releaseDebugRef = useRef<{ count: number; lastAt: number | null }>({ count: 0, lastAt: null });
  const reattachDebugRef = useRef<DebugClientSession["reattached"]>({ count: 0, lastAt: null, lastReason: null });
  const hiddenReleaseDueAtRef = useRef<number | null>(null);

  // One lease request: it resets the session's idle countdown (renewIdleTimer())
  // and reports what is under way there (SessionLeaseReply). A reply that does
  // not come within SESSION_LEASE_TIMEOUT_MS, or no network, is "unanswered";
  // an error reply is null.
  const requestLease = useCallback((sid: string): Promise<SessionLeaseOutcome> => {
    const pending = leaseRequestRef.current;
    if (pending?.sid === sid) return pending.promise;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SESSION_LEASE_TIMEOUT_MS);
    const request: { sid: string; promise: Promise<SessionLeaseOutcome> } = { sid, promise: Promise.resolve(null) };
    request.promise = (async (): Promise<SessionLeaseOutcome> => {
      let httpStatus: number | null = null;
      let result: SessionLeaseOutcome = null;
      const startedAt = Date.now();
      leaseDebugRef.current.inFlightSince = startedAt;
      leaseDebugRef.current.requests += 1;
      try {
        const { status, reply } = await renewSessionLease(sid, controller.signal);
        httpStatus = status;
        result = reply;
        return result;
      } catch (error) {
        // Timed out (queued behind open streams) or no network. A body that is no
        // JSON counts as an error reply.
        result = controller.signal.aborted || error instanceof TypeError ? "unanswered" : null;
        return result;
      } finally {
        clearTimeout(timeout);
        if (leaseRequestRef.current === request) leaseRequestRef.current = null;
        // The debug panel's record of it; whatever the reply holds, it cannot throw from here.
        try {
          const lease = leaseDebugRef.current;
          const at = Date.now();
          const outcome = result === "unanswered" ? "unanswered" : result === null ? "error" : "reply";
          if (outcome === "unanswered") lease.unanswered += 1;
          if (outcome === "error") lease.errors += 1;
          const reply = typeof result === "object" && result !== null ? result : null;
          lease.inFlightSince = null;
          lease.last = {
            at,
            durationMs: Math.max(0, at - startedAt),
            outcome,
            httpStatus,
            reply: reply && {
              running: reply.running === true,
              awaitingInput: reply.awaitingInput === true,
              subagentsActive: reply.subagentsActive === true,
            },
          };
        } catch {
          // The debug panel's record is never worth a failed lease.
        }
      }
    })();
    leaseRequestRef.current = request;
    return request.promise;
  }, []);

  // A page hidden for HIDDEN_PAGE_GRACE_MS lets go of the selected session's
  // stream while nothing needs it (#1283): each one holds a browser connection,
  // and over HTTP/1.1 a few background tabs exhaust the six per origin, so every
  // other request (Settings, message sync) queues in the browser until a tab
  // closes. A run, a `!` command, a compaction or an open extension dialog in the
  // page keeps it without asking. Otherwise the grace ends with a lease request,
  // and the stream closes only if its reply shows nothing under way
  // (canReleaseHiddenEventStream(): a run another tab started, an extension
  // dialog, a subagent whose end starts a turn here); the check repeats each
  // grace while hidden. A run that settles while hidden starts the grace again,
  // which also covers extension follow-ups right after prompt_done.
  useEffect(() => {
    const sid = sessionId;
    if (!sid || !eventStreamIdle) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const releasable = () => (
      !disposed
      && document.visibilityState === "hidden"
      && !eventStreamReleasedRef.current
      && sessionIdRef.current === sid
      && sessionPropIdRef.current === sid
      && !agentRunningRef.current
      && !bashRunningRef.current
    );
    const check = async () => {
      timer = null;
      hiddenReleaseDueAtRef.current = null;
      if (!releasable()) return;
      const reply = await requestLease(sid);
      if (!releasable()) return;
      if (!canReleaseHiddenEventStream(reply)) {
        arm();
        return;
      }
      eventStreamReleasedRef.current = true;
      releaseDebugRef.current = { count: releaseDebugRef.current.count + 1, lastAt: Date.now() };
      closeEvents("released");
    };
    const arm = () => {
      if (timer !== null) return;
      timer = setTimeout(() => void check(), HIDDEN_PAGE_GRACE_MS);
      hiddenReleaseDueAtRef.current = Date.now() + HIDDEN_PAGE_GRACE_MS;
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        arm();
      } else if (timer) {
        clearTimeout(timer);
        timer = null;
        hiddenReleaseDueAtRef.current = null;
      }
    };
    if (document.visibilityState === "hidden") arm();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      hiddenReleaseDueAtRef.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [agentRunningRef, bashRunningRef, closeEvents, eventStreamIdle, eventStreamReattachCount, eventStreamReleasedRef, requestLease, sessionId, sessionIdRef, sessionPropIdRef]);

  // Open a released stream again and read what it missed (a run another tab, a
  // device or an extension started or finished, statuses), shown as the mount
  // shows it. `connected` resumes a streaming run and replays pending extension
  // dialogs, so their completion and attention notifications reach the page as
  // if it had never let go. Nothing is resent.
  reattachEventStreamRef.current = (sid: string, reason: "visible" | "activity") => {
    if (!eventStreamReleasedRef.current || endedSessionRef.current === sid) return;
    eventStreamReleasedRef.current = false;
    reattachDebugRef.current = { count: reattachDebugRef.current.count + 1, lastAt: Date.now(), lastReason: reason };
    setEventStreamReattachCount((count) => count + 1);
    if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || sessionPropIdRef.current !== sid) return;
    maintainEventsConnected(sid);
    void loadSession(sid, false, true).then((loadedAgentState) => {
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return;
      applyLoadedAgentState(sid, loadedAgentState);
    });
  };

  // The page keeps its selected session alive with a lease renewal every
  // SESSION_LEASE_RENEW_INTERVAL_MS, each one resetting the session's idle
  // countdown, whether or not it holds the event stream: a hidden page lets go
  // of the stream (#1283), not of the session, so the idle wrapper and an
  // extension's timer in it live on. A released page
  // reads each reply and opens the stream again as soon as something is under
  // way (sessionLeaseShowsActivity()); one that comes back opens it at once. A
  // dead stream is the connection's heartbeat watchdog's to notice.
  useEffect(() => {
    const sid = sessionId;
    if (!sid) return;
    let disposed = false;
    const leaseDebug = leaseDebugRef.current;
    const renew = async () => {
      const reply = await requestLease(sid);
      if (disposed || document.visibilityState !== "hidden") return;
      if (sessionLeaseShowsActivity(reply)) reattachEventStreamRef.current(sid, "activity");
    };
    void renew();
    const interval = setInterval(() => void renew(), SESSION_LEASE_RENEW_INTERVAL_MS);
    leaseDebug.renewStartedAt = Date.now();
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      reattachEventStreamRef.current(sid, "visible");
      // A frozen background page renewed nothing; coming back renews at once.
      void renew();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      clearInterval(interval);
      leaseDebug.renewStartedAt = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [requestLease, sessionId]);

  return { leaseDebugRef, releaseDebugRef, reattachDebugRef, hiddenReleaseDueAtRef };
}
export type SessionLease = ReturnType<typeof useSessionLease>;
