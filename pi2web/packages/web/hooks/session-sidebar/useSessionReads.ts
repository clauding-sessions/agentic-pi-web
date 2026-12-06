// When a session counts as read, here and in every browser (#1559), and
// what a run's end marks: a background completion gets this browser's
// unread marker (and the app's chime), the session on screen is read.
import { useCallback, useEffect, useRef } from "react";
import type { SessionUiState, SessionUiStateRequest } from "@pi2web/shared/ui-state";
import { countFaviconUnread, syncFaviconBadge } from "@/lib/browser/favicon-badge";
import { isHiddenRelation, type SessionFamily } from "@/lib/sessions/session-family";
import { familyIds } from "@/lib/session-tree/families";
import { manualMarkTime, needsRead } from "@/lib/session-sidebar/unread-markers";
import { isPageAttended, subscribePageAttention } from "@/lib/browser/user-attention";
import { RUNNING_SESSIONS_POLL_MS, type SessionList } from "./useSessionList";
import type { UnreadMarksState } from "./useUnreadMarks";

interface Options {
  selectedSessionId: string | null;
  readAt: SessionUiState["readAt"];
  applyUiStateRequest: (request: SessionUiStateRequest) => Promise<boolean>;
  unread: UnreadMarksState;
  list: SessionList;
  onBackgroundTaskDone?: (sessionIds: string[], since: number) => void;
  hiddenFinishedSessionIds?: Set<string>;
}

export function useSessionReads({ selectedSessionId, readAt, applyUiStateRequest, unread, list, onBackgroundTaskDone, hiddenFinishedSessionIds }: Options) {
  const { unreadMarks, setUnreadMarks, unreadSessionIds } = unread;
  const {
    allSessions,
    runningSessionIds,
    awaitingInputSessionIds,
    subagentsActiveSessionIds,
    loadSessions,
    serverClock,
    runningObservedAtRef,
    currentSuppressedCompletionSessionIdsRef,
  } = list;
  const selectedSessionIdRef = useRef(selectedSessionId);
  selectedSessionIdRef.current = selectedSessionId;
  // Selected sessions whose run finished while nobody was looking at the
  // page: read as soon as someone is (subscribePageAttention below).
  const pendingReadIdsRef = useRef(new Set<string>());
  const readsInFlightRef = useRef(new Set<string>());
  const previousRunningSessionIdsRef = useRef<Set<string>>(new Set());
  const previousActiveSessionIdsRef = useRef<Set<string>>(new Set());
  const previousSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());

  // What the read triggers below read when they fire: an input, a poll's
  // answer, a selection; never a closure from an older render.
  const readContextRef = useRef({ allSessions, readAt, unreadMarks, runningSessionIds, subagentsActiveSessionIds });
  readContextRef.current = { allSessions, readAt, unreadMarks, runningSessionIds, subagentsActiveSessionIds };

  // Records on the server that someone looking at a page has seen `ids`. In
  // the background: a refused write shows no toast, and the next look tries again.
  const sendRead = useCallback((ids: readonly string[]) => {
    const inFlight = readsInFlightRef.current;
    const wanted = [...new Set(ids)].filter((id) => !inFlight.has(id));
    if (wanted.length === 0) return;
    for (const id of wanted) inFlight.add(id);
    void applyUiStateRequest({ action: "read", ids: wanted }).then((ok) => {
      for (const id of wanted) {
        inFlight.delete(id);
        if (ok) pendingReadIdsRef.current.delete(id);
      }
    });
  }, [applyUiStateRequest]);

  // A look at `id` (opening it, coming back to the page on it) is a read
  // when someone is looking, the session is not running (its end is read on
  // its own, below) and there is something new to read.
  const readIfSeen = useCallback((id: string, marked: boolean) => {
    const context = readContextRef.current;
    if (context.runningSessionIds.has(id) || context.subagentsActiveSessionIds.has(id)) return;
    if (!isPageAttended()) {
      // Opened with nobody at the page (a tab the browser restored): the
      // marker this page held goes, but the read waits for someone to look.
      if (marked) pendingReadIdsRef.current.add(id);
      return;
    }
    const session = context.allSessions.find((item) => item.id === id);
    const modifiedMs = session ? Date.parse(session.modified) : Number.NaN;
    const last = context.readAt && Object.prototype.hasOwnProperty.call(context.readAt, id) ? context.readAt[id] : undefined;
    if (needsRead({
      readAt: last,
      modifiedMs: Number.isFinite(modifiedMs) ? modifiedMs : undefined,
      marked,
      pending: pendingReadIdsRef.current.has(id),
    })) {
      sendRead([id]);
    }
  }, [sendRead]);

  // Someone is at the page again (the first input, a return after a while
  // away): the session on screen has been seen.
  useEffect(() => subscribePageAttention(() => {
    const id = selectedSessionIdRef.current;
    if (id) readIfSeen(id, false);
  }), [readIfSeen]);

  // The tab strip's favicon mirrors what the rows show (#1483): a persistent
  // badge after the completion sound fades, cleared the same way the blue dot is.
  // Sessions that finished while the tab was hidden count too (#1484): the rows
  // exclude the selected session ("already looking"), which is false while hidden.
  useEffect(() => {
    syncFaviconBadge({
      awaiting: awaitingInputSessionIds.size,
      unread: countFaviconUnread(unreadSessionIds, hiddenFinishedSessionIds),
    });
  }, [awaitingInputSessionIds, unreadSessionIds, hiddenFinishedSessionIds]);

  useEffect(() => {
    const previous = previousRunningSessionIdsRef.current;
    const completedInBackground = [...previous].filter((id) => !runningSessionIds.has(id) && id !== selectedSessionId);
    // A session is done once it neither runs nor waits for a subagent's report, which starts
    // another run there: its first run's end is not the task's (#1434). Leaving that set is the
    // completion, so a last run too short for any poll to see still counts.
    const active = new Set([...runningSessionIds, ...subagentsActiveSessionIds]);
    const finishedInBackground = [...previousActiveSessionIdsRef.current].filter((id) => !active.has(id) && id !== selectedSessionId);
    // Subagent runs and side chats finish silently: a side chat is an aside
    // the user drives, not a background task that owes a notification.
    const knownSubagentIds = new Set(
      allSessions
        .filter((session) => isHiddenRelation(session.relation))
        .map((session) => session.id),
    );
    const completedWithNotifications = finishedInBackground.filter(
      (id) => !previousSuppressedCompletionSessionIdsRef.current.has(id) && !knownSubagentIds.has(id),
    );
    const newlyRunning = [...runningSessionIds].filter((id) => !previous.has(id));

    if (completedWithNotifications.length > 0 || newlyRunning.length > 0) {
      // Dated by the last poll that saw them running, on the server's clock.
      const observedAt = runningObservedAtRef.current.before;
      const markedAt = serverClock.toServer(observedAt ?? undefined);
      setUnreadMarks((prev) => {
        const next = new Map(prev);
        runningSessionIds.forEach((id) => next.delete(id));
        completedWithNotifications.forEach((id) => next.set(id, markedAt));
        return next;
      });
    }
    // The session on screen finished: read now if someone is looking, else
    // as soon as someone is. Not a look's read: its file may not show the
    // run's end yet, so it is written whatever readAt holds.
    if (selectedSessionId && previousActiveSessionIdsRef.current.has(selectedSessionId) && !active.has(selectedSessionId)) {
      if (isPageAttended()) sendRead([selectedSessionId]);
      else pendingReadIdsRef.current.add(selectedSessionId);
    }
    const hasUnlistedRunningSession = newlyRunning.some(
      (id) => !allSessions.some((session) => session.id === id),
    );
    // Not forced: a run's agent_end has already invalidated the server's list,
    // and a forced rescan here, in every tab not showing that session, bumped
    // the version again and made all the others reload once more.
    if (completedInBackground.length > 0 || hasUnlistedRunningSession) {
      void loadSessions();
    }
    if (completedWithNotifications.length > 0) {
      // They finished after the poll that last saw them running started. Without one
      // (the set came from the session list), the last two polls' span stands in.
      const since = runningObservedAtRef.current.before ?? Date.now() - 2 * RUNNING_SESSIONS_POLL_MS;
      onBackgroundTaskDone?.(completedWithNotifications, since);
    }

    previousRunningSessionIdsRef.current = runningSessionIds;
    previousActiveSessionIdsRef.current = active;
    const previousSuppressed = previousSuppressedCompletionSessionIdsRef.current;
    previousSuppressedCompletionSessionIdsRef.current = new Set(
      [...active].filter(
        (id) => currentSuppressedCompletionSessionIdsRef.current.has(id) || knownSubagentIds.has(id)
          // A subagent waiting for its own subagents is no longer listed as suppressed.
          || (previousSuppressed.has(id) && !runningSessionIds.has(id)),
      ),
    );
  }, [runningSessionIds, subagentsActiveSessionIds, selectedSessionId, allSessions, loadSessions, onBackgroundTaskDone, sendRead, serverClock, runningObservedAtRef, currentSuppressedCompletionSessionIdsRef, setUnreadMarks]);

  // Opening a session reads it here, and everywhere once someone has looked.
  useEffect(() => {
    if (!selectedSessionId) return;
    const marked = readContextRef.current.unreadMarks.has(selectedSessionId);
    readIfSeen(selectedSessionId, marked);
    if (!marked) return;
    setUnreadMarks((prev) => {
      if (!prev.has(selectedSessionId)) return prev;
      const next = new Map(prev);
      next.delete(selectedSessionId);
      return next;
    });
  }, [selectedSessionId, readIfSeen, setUnreadMarks]);

  // Mark as read is a read like any other: other browsers drop their
  // markers too. Mark as unread stays in this browser, dated after the last
  // read so that read does not clear it at once.
  const markFamilyRead = useCallback((family: SessionFamily, read: boolean) => {
    if (read) {
      const marks = readContextRef.current.unreadMarks;
      sendRead([family.root.id, ...familyIds(family).filter((id) => marks.has(id))]);
    }
    const reads = readContextRef.current.readAt;
    const lastRead = reads && Object.prototype.hasOwnProperty.call(reads, family.root.id) ? reads[family.root.id] : undefined;
    const markedAt = manualMarkTime(serverClock.toServer(), lastRead);
    setUnreadMarks((prev) => {
      const next = new Map(prev);
      if (read) {
        for (const id of familyIds(family)) next.delete(id);
      } else {
        // Subagents never carry the marker (loadSessions prunes them).
        next.set(family.root.id, markedAt);
      }
      return next;
    });
  }, [sendRead, serverClock, setUnreadMarks]);

  // Unread markers coming back (Undo, a refused archive) with their times,
  // except on the session that is open by now: it has been read.
  const restoreUnread = useCallback((entries: ReadonlyArray<readonly [string, number]>) => {
    if (entries.length === 0) return;
    setUnreadMarks((prev) => {
      const next = new Map(prev);
      for (const [id, at] of entries) {
        if (id !== selectedSessionIdRef.current && !next.has(id)) next.set(id, at);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [setUnreadMarks]);

  return { markFamilyRead, restoreUnread };
}
