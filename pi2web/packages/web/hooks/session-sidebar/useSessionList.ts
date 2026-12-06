// The sidebar's sessions and what runs in them, from the server: the list (a
// summary first, its details once the selected chat had a chance to load),
// and the running poll, which also reloads the list when its version moved.
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { readRunningSessions } from "@/lib/api/agent";
import { listSessions } from "@/lib/api/sessions";
import { noteRunningPoll } from "@/lib/debug/page-debug";
import { listedUnreadMarks, sameIdsOr } from "@/lib/session-sidebar/running";
import type { SessionInfo } from "@/lib/types";
import { createServerClock } from "@/lib/session-sidebar/unread-markers";

export const RUNNING_SESSIONS_POLL_MS = 2500;
const SESSION_DETAILS_HYDRATION_DELAY_MS = 750;
// How long the running poll leaves an unknown list version to the first summary (a cold disk).
const INITIAL_SUMMARY_WAIT_MS = 15_000;

interface Options {
  refreshKey: number | undefined;
  setUnreadMarks: Dispatch<SetStateAction<Map<string, number>>>;
  /** Pins and archive changed in another window: the running poll's answer says so. */
  noteUiRevision: (revision: number | null | undefined) => void;
  onRunningSessionIdsChange?: (ids: Set<string>) => void;
  onSessionsChange?: (sessions: SessionInfo[]) => void;
}

export function useSessionList({ refreshKey, setUnreadMarks, noteUiRevision, onRunningSessionIdsChange, onSessionsChange }: Options) {
  const [allSessions, setAllSessions] = useState<SessionInfo[]>([]);
  // Tracked in a ref only: the version is compared against the polled value to
  // decide whether the list needs reloading, and no render reads it.
  const sessionListVersionRef = useRef<number | null>(null);
  const sessionLoadIdRef = useRef(0);
  // While the first summary list is in flight, the running poll must not take the
  // unknown list version for an invalidation and supersede it with a full scan.
  // Bounded: a summary request that stalls (a dropped phone connection) must not
  // keep the poll from loading the list forever.
  const initialSummaryStartedAtRef = useRef<number | null>(null);
  const [loading, setLoading] = useState(true);
  // The first paint lists summary rows (their time is the file's mtime); the
  // project order is first saved from the full details.
  const [sessionDetailsLoaded, setSessionDetailsLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const [awaitingInputSessionIds, setAwaitingInputSessionIds] = useState<Set<string>>(() => new Set());
  const [remoteDisconnectedSessionIds, setRemoteDisconnectedSessionIds] = useState<Set<string>>(() => new Set());
  // Sessions whose subagents can still report back with a run there: not done yet (#1434).
  const [subagentsActiveSessionIds, setSubagentsActiveSessionIds] = useState<Set<string>>(() => new Set());
  // When (this page's clock) the running set was last observed (`latest`),
  // and the observation before it (`before`). A completion shows in the
  // latest answer, so `before` is the last time its session was seen running:
  // its marker is dated then, no later than the run's end, so a read written
  // at that end covers it, and a read written earlier in the run does not.
  const runningObservedAtRef = useRef<{ latest: number | null; before: number | null }>({ latest: null, before: null });
  // The server clock as this page estimates it, one per sidebar.
  const [serverClock] = useState(() => createServerClock());
  const currentSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());
  // Once polling has delivered a snapshot it is the source of truth for
  // running state; late /api/sessions responses must not overwrite it.
  const runningPollAuthoritativeRef = useRef(false);
  const detailsHydrationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // `alongside` runs in the same render as the new list, when it lands: the
  // running poll's answer, so the two never show one state each.
  const loadSessions = useCallback(async (showLoading = false, force = false, summary = false, alongside?: () => void): Promise<boolean> => {
    const loadId = ++sessionLoadIdRef.current;
    try {
      if (showLoading) setLoading(true);
      const data = await listSessions({ summary, force });
      if (loadId !== sessionLoadIdRef.current) return false;
      sessionListVersionRef.current = data.sessionListVersion;
      setAllSessions(data.sessions);
      alongside?.();
      // A summary row whose file changed since the last scan is the only one
      // without its details; the others were checked against their file's stat.
      const needsDetails = data.sessions.some((session) => session.detailsPending === true);
      if (!summary || !needsDetails) setSessionDetailsLoaded(true);
      // Treat the fetched running set as an initial fallback only. Once the
      // lightweight poll is live, a slow session-list fetch cannot overwrite it.
      if (!runningPollAuthoritativeRef.current) {
        currentSuppressedCompletionSessionIdsRef.current = new Set(
          data.completionNotificationSuppressedSessionIds ?? [],
        );
        runningObservedAtRef.current = { latest: Date.now(), before: runningObservedAtRef.current.latest };
        setRunningSessionIds((previous) => sameIdsOr(previous, data.runningSessionIds ?? []));
        setAwaitingInputSessionIds((previous) => sameIdsOr(previous, data.awaitingInputSessionIds ?? []));
        setRemoteDisconnectedSessionIds((previous) => sameIdsOr(previous, data.remoteDisconnectedSessionIds ?? []));
      }
      setUnreadMarks((prev) => listedUnreadMarks(prev, data.sessions));
      setError(null);
      return needsDetails;
    } catch (e) {
      if (loadId === sessionLoadIdRef.current) setError(String(e));
      return false;
    } finally {
      if (loadId === sessionLoadIdRef.current) setLoading(false);
    }
  }, [setUnreadMarks]);

  const initialLoadDone = useRef(false);
  useEffect(() => {
    const isFirst = !initialLoadDone.current;
    initialLoadDone.current = true;
    let active = true;

    if (isFirst) {
      // Header/stat metadata is enough to select the URL session and paint the
      // sidebar. Hydrate exact counts, names, and first messages once the
      // selected chat has had a chance to start loading, and only when the
      // summary has rows a full scan still owes.
      initialSummaryStartedAtRef.current = Date.now();
      void loadSessions(true, false, true).then((needsDetails) => {
        initialSummaryStartedAtRef.current = null;
        if (!active || !needsDetails) return;
        detailsHydrationTimerRef.current = setTimeout(() => {
          detailsHydrationTimerRef.current = null;
          if (active) void loadSessions(false, true);
        }, SESSION_DETAILS_HYDRATION_DELAY_MS);
      });
    } else {
      // Every refreshKey bump follows a change the server already invalidated
      // the list for (a run's agent_end, a fork, a delete, a name, a new
      // session). Forcing would rescan again and bump the version, so every
      // other open tab would reload the list once more.
      void loadSessions();
    }

    return () => {
      active = false;
      if (detailsHydrationTimerRef.current) {
        clearTimeout(detailsHydrationTimerRef.current);
        detailsHydrationTimerRef.current = null;
      }
    };
  }, [loadSessions, refreshKey]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };

    const schedule = () => {
      clearTimer();
      if (stopped || document.visibilityState !== "visible") return;
      timer = setTimeout(() => void poll(), RUNNING_SESSIONS_POLL_MS);
    };

    const poll = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      const current = new AbortController();
      controller?.abort();
      controller = current;
      // The debug panel's record of this poll (noteRunningPoll() in the finally): the request
      // alone, up to its answer, without the session-list reload that may follow.
      const startedAt = Date.now();
      let answeredAt: number | null = null;
      let outcome: "ok" | "error" | "aborted" = "error";
      let httpStatus: number | null = null;
      try {
        const { status, reply: data } = await readRunningSessions(current.signal);
        httpStatus = status;
        if (!data) return;
        outcome = "ok";
        answeredAt = Date.now();
        if (stopped || controller !== current) return;
        runningPollAuthoritativeRef.current = true;
        if (typeof data.serverNow === "number") serverClock.note(data.serverNow, startedAt, answeredAt);
        // The request's start: the server saw this set no earlier, so a marker dated by it is never late.
        runningObservedAtRef.current = { latest: startedAt, before: runningObservedAtRef.current.latest };
        currentSuppressedCompletionSessionIdsRef.current = new Set(
          data.completionNotificationSuppressedSessionIds ?? [],
        );
        // The answer's running sets, applied with the session list of the same
        // moment: a run's end comes with a new list version (agent_end), and
        // shown before that list, the session would be idle with the times
        // of before its run.
        let applied = false;
        const applyRunning = () => {
          if (applied || stopped || controller !== current) return;
          applied = true;
          setRunningSessionIds((previous) => sameIdsOr(previous, data.runningSessionIds ?? []));
          setAwaitingInputSessionIds((previous) => sameIdsOr(previous, data.awaitingInputSessionIds ?? []));
          setRemoteDisconnectedSessionIds((previous) => sameIdsOr(previous, data.remoteDisconnectedSessionIds ?? []));
          setSubagentsActiveSessionIds((previous) => sameIdsOr(previous, data.subagentsActiveSessionIds ?? []));
        };
        // Pins and archive changed in another window: reload them.
        noteUiRevision(data.sessionUiStateRevision);
        // The first summary may still be in flight (a cold disk): its version is
        // unknown, not stale, so a full scan must not supersede it.
        const summaryStartedAt = initialSummaryStartedAtRef.current;
        const summaryInFlight = summaryStartedAt !== null && Date.now() - summaryStartedAt < INITIAL_SUMMARY_WAIT_MS;
        if (!summaryInFlight && data.sessionListVersion !== sessionListVersionRef.current) {
          // Reuse the invalidated cache; forcing a scan would change the version again.
          await loadSessions(false, false, false, applyRunning);
        }
        // No list to wait for, or its load failed or was overtaken.
        applyRunning();
      } catch {
        // Keep the last known state; the next visible-tab poll retries.
        outcome = current.signal.aborted ? "aborted" : "error";
      } finally {
        if (controller === current) controller = null;
        schedule();
        // Assignments only, after the next poll is scheduled: it cannot change how polling goes on.
        noteRunningPoll(startedAt, outcome, httpStatus, answeredAt);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void poll();
        return;
      }
      clearTimer();
      controller?.abort();
      controller = null;
    };

    void poll();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopped = true;
      clearTimer();
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [loadSessions, noteUiRevision, serverClock]);

  useEffect(() => {
    onRunningSessionIdsChange?.(runningSessionIds);
  }, [onRunningSessionIdsChange, runningSessionIds]);

  useEffect(() => {
    onSessionsChange?.(allSessions);
  }, [allSessions, onSessionsChange]);

  return {
    allSessions,
    setAllSessions,
    loading,
    sessionDetailsLoaded,
    error,
    loadSessions,
    runningSessionIds,
    awaitingInputSessionIds,
    remoteDisconnectedSessionIds,
    subagentsActiveSessionIds,
    runningObservedAtRef,
    currentSuppressedCompletionSessionIdsRef,
    serverClock,
  };
}

export type SessionList = ReturnType<typeof useSessionList>;
export type LoadSessions = SessionList["loadSessions"];
