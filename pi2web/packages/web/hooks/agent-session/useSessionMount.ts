// The view's life: on mount, the session's cached view at once and a fresh read behind it; on
// unmount (a session switch), the settled view kept for coming back, and everything let go.
import { useEffect, type RefObject } from "react";
import type { SessionData } from "@/lib/api/sessions";
import { clearDraft } from "@/lib/chat-input/draft-store";
import {
  deleteSessionViewSnapshot,
  getSessionViewSnapshot,
  setSessionViewSnapshot,
  snapshotCoversLoadedEntries,
} from "@/lib/agent-session/session-view-cache";
import type { DebugStreamCloseReason } from "@/lib/debug/debug-types";
import type { SessionInfo } from "@/lib/types";
import type { SessionRuntime } from "./useSessionRuntime";
import type { SessionView } from "./useSessionView";

interface Options {
  session: SessionInfo | null;
  isNew: boolean;
  newSessionDraftKey: string | null;
  runtime: SessionRuntime;
  view: SessionView;
  usage: { contextUsageRequestIdRef: RefObject<number>; contextUsageAppliedIdRef: RefObject<number> };
  loadSession: (sid: string, showLoading?: boolean, includeState?: boolean, options?: { force?: boolean }) => Promise<unknown>;
  applyLoadedAgentState: (sid: string, loadedAgentState: unknown) => void;
  newSession: { newSessionPromotedRef: RefObject<boolean> };
  delivery: { releaseUnconfirmedSendRef: RefObject<() => void> };
  liveFollowFrameRef: RefObject<number | null>;
  bashRecoveryIdRef: RefObject<number>;
  cancelEventStreamGrace: () => void;
  closeEvents: (reason?: DebugStreamCloseReason) => void;
}

export function useSessionMount({
  session, isNew, newSessionDraftKey, runtime, view, usage, loadSession, applyLoadedAgentState, newSession, delivery,
  liveFollowFrameRef, bashRecoveryIdRef, cancelEventStreamGrace, closeEvents,
}: Options) {
  const { sessionHookMountedRef, sessionIdRef } = runtime;
  const {
    setData, setActiveLeafId, setMessages, setEntryIds, setHistoryCursor, setHasEarlierMessages, setEarlierTurnCount, setError, setLoading,
    messagesRef, entryIdsRef, activeLeafIdRef, historyCursorRef, hasEarlierMessagesRef, earlierTurnCountRef,
  } = view;
  const { contextUsageRequestIdRef, contextUsageAppliedIdRef } = usage;

  // Load session on mount
  useEffect(() => {
    sessionHookMountedRef.current = true;
    // Usage reads started before a remount are stale.
    contextUsageAppliedIdRef.current = contextUsageRequestIdRef.current;
    if (session) {
      sessionIdRef.current = session.id;
      // Snapshot fast path: show the cached history window immediately, then
      // run the normal forced read in the background as the freshness check.
      // Only the settled history fields are restored — no streaming, queue, or
      // run state — and the background read remains authoritative.
      const cached = getSessionViewSnapshot(session.id);
      if (cached) {
        setData({
          sessionId: session.id,
          filePath: "",
          totalActiveMs: cached.totalActiveMs ?? 0,
          tree: cached.summaryTree as SessionData["tree"],
          leafId: cached.leafId,
          context: {
            messages: cached.messages,
            entryIds: cached.entryIds,
            oldestEntryId: cached.oldestEntryId,
            hasMore: cached.hasMore,
            turnsBefore: cached.turnsBefore,
            thinkingLevel: cached.thinkingLevel,
            model: cached.model,
          },
          stats: cached.stats as SessionData["stats"],
        });
        activeLeafIdRef.current = cached.leafId;
        messagesRef.current = cached.messages;
        entryIdsRef.current = cached.entryIds;
        historyCursorRef.current = cached.oldestEntryId;
        hasEarlierMessagesRef.current = cached.hasMore;
        earlierTurnCountRef.current = cached.turnsBefore;
        setActiveLeafId(cached.leafId);
        setMessages(cached.messages);
        setEntryIds(cached.entryIds);
        setHistoryCursor(cached.oldestEntryId);
        setHasEarlierMessages(cached.hasMore);
        setEarlierTurnCount(cached.turnsBefore);
        setError(null);
        setLoading(false);
      }
      loadSession(session.id, !cached, true, { force: true }).then((loadedAgentState) => {
        applyLoadedAgentState(session.id, loadedAgentState);
      });
    }
    return () => {
      sessionHookMountedRef.current = false;
      const abandonedDraftKey = isNew ? newSessionDraftKey : null;
      if (abandonedDraftKey) {
        queueMicrotask(() => {
          if (!sessionHookMountedRef.current && !newSession.newSessionPromotedRef.current) {
            clearDraft(abandonedDraftKey);
          }
        });
      }
      // Persist the settled view of the outgoing session so switching back can
      // restore it instantly. Only when the cached window still covers every
      // entry the UI has loaded (paged-in history included).
      const sid = sessionIdRef.current;
      const currentData = view.dataRef.current;
      if (sid && currentData && currentData.sessionId === sid && currentData.snapshotRevision) {
        const existing = getSessionViewSnapshot(sid);
        const entryIds = entryIdsRef.current;
        const coverable = !existing || snapshotCoversLoadedEntries(existing, entryIds);
        if (coverable) {
          setSessionViewSnapshot({
            sessionId: sid,
            revision: currentData.snapshotRevision,
            messages: messagesRef.current,
            entryIds: entryIdsRef.current,
            leafId: activeLeafIdRef.current,
            oldestEntryId: historyCursorRef.current,
            hasMore: hasEarlierMessagesRef.current,
            turnsBefore: earlierTurnCountRef.current,
            summaryTree: currentData.tree,
            thinkingLevel: currentData.context.thinkingLevel,
            model: currentData.context.model,
            stats: currentData.stats,
            totalActiveMs: currentData.totalActiveMs,
            loadedEntryIds: entryIdsRef.current,
          });
        } else {
          deleteSessionViewSnapshot(sid);
        }
      }
      // After the snapshot above, so the bubble of a send given back leaves it.
      delivery.releaseUnconfirmedSendRef.current();
      if (liveFollowFrameRef.current !== null) {
        cancelAnimationFrame(liveFollowFrameRef.current);
        liveFollowFrameRef.current = null;
      }
      bashRecoveryIdRef.current += 1;
      cancelEventStreamGrace();
      closeEvents();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
