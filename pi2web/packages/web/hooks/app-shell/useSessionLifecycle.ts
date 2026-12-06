// A session's life as the main view follows it: a fresh composer's session gets its real id from pi,
// a fork lands, the URL's session is not listed, a session is deleted (or its extension ended it).

import { useCallback, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { SelectSessionOptions } from "@/lib/session-sidebar/control";
import { listSessions } from "@/lib/api/sessions";
import { randomId } from "@/lib/random-id";
import type { AppRouter } from "@/lib/navigation/router";
import { clearTabOpenSession } from "@/lib/navigation/tab-session";
import type { SessionInfo } from "@/lib/types";

export interface SessionLifecycleOptions {
  router: AppRouter;
  setSelectedSession: Dispatch<SetStateAction<SessionInfo | null>>;
  selectedSessionRef: RefObject<SessionInfo | null>;
  setRefreshKey: Dispatch<SetStateAction<number>>;
  initialLinkedSessionId: string | null;
  setInitialSessionRestored: Dispatch<SetStateAction<boolean>>;
  navigation: {
    invalidateWorkspaceRestore: () => void;
    activeNewSessionDraftKeyRef: RefObject<string | null>;
    skipWorkspaceRestoreRef: RefObject<boolean>;
    setNewSessionCwd: Dispatch<SetStateAction<string | null>>;
    setNewSessionDraftId: Dispatch<SetStateAction<string>>;
    setSessionKey: Dispatch<SetStateAction<number>>;
    handleSelectSession: (session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => void;
  };
  clearSessionView: () => void;
  closeSessionPanels: () => void;
}

export function useSessionLifecycle({
  router,
  setSelectedSession,
  selectedSessionRef,
  setRefreshKey,
  initialLinkedSessionId,
  setInitialSessionRestored,
  navigation,
  clearSessionView,
  closeSessionPanels,
}: SessionLifecycleOptions) {
  const {
    invalidateWorkspaceRestore,
    activeNewSessionDraftKeyRef,
    skipWorkspaceRestoreRef,
    setNewSessionCwd,
    setNewSessionDraftId,
    setSessionKey,
    handleSelectSession,
  } = navigation;

  // Client-built transient SessionInfo (new session / fork) lacks the
  // server-computed projectKey, which the same-project check in
  // handleCwdChange relies on. Hydrate it from the session list so switching
  // worktrees right after creating a session doesn't close the chat.
  const hydrateSelectedSession = useCallback((sessionId: string) => {
    void listSessions()
      .then((d) => {
        const full = d.sessions.find((s) => s.id === sessionId);
        if (!full) return;
        setSelectedSession((prev) => (
          prev?.id === sessionId
            ? { ...prev, ...full, transient: full.transient ?? false }
            : prev
        ));
      })
      .catch(() => {});
  }, [setSelectedSession]);

  // Called by ChatWindow when a new session gets its real id from pi
  const handleSessionCreated = useCallback((session: SessionInfo, sourceDraftKey: string) => {
    setRefreshKey((k) => k + 1);
    if (activeNewSessionDraftKeyRef.current !== sourceDraftKey) return;
    invalidateWorkspaceRestore();
    activeNewSessionDraftKeyRef.current = null;
    setNewSessionCwd(null);
    setSelectedSession(session);
    hydrateSelectedSession(session.id);
    router.replace(`?session=${encodeURIComponent(session.id)}`, { scroll: false });
  }, [activeNewSessionDraftKeyRef, invalidateWorkspaceRestore, router, hydrateSelectedSession, setNewSessionCwd, setRefreshKey, setSelectedSession]);

  const handleSessionForked = useCallback((newSessionId: string, session?: SessionInfo) => {
    if (session) {
      // A fork into another folder is another project's session: opened as a
      // pick from the list, so the shell adopts its project before the sidebar
      // reports the new cwd (which would otherwise close it as stale).
      setRefreshKey((k) => k + 1);
      handleSelectSession(session);
      return;
    }
    invalidateWorkspaceRestore();
    activeNewSessionDraftKeyRef.current = null;
    setRefreshKey((k) => k + 1);
    setSessionKey((k) => k + 1);
    setNewSessionCwd(null);
    setSelectedSession((prev) => ({
      ...(prev ?? { path: "", cwd: "", created: "", modified: "", messageCount: 0, firstMessage: "" }),
      id: newSessionId,
      transient: false,
    }));
    hydrateSelectedSession(newSessionId);
    router.replace(`?session=${encodeURIComponent(newSessionId)}`, { scroll: false });
  }, [activeNewSessionDraftKeyRef, handleSelectSession, invalidateWorkspaceRestore, router, hydrateSelectedSession, setNewSessionCwd, setRefreshKey, setSelectedSession, setSessionKey]);

  // The sidebar calls this when the initial session is not in its list.
  const handleInitialRestoreDone = useCallback(() => {
    setInitialSessionRestored(true);
    if (initialLinkedSessionId) skipWorkspaceRestoreRef.current = true;
  }, [initialLinkedSessionId, setInitialSessionRestored, skipWorkspaceRestoreRef]);

  const handleSessionDeleted = useCallback((sessionId: string) => {
    invalidateWorkspaceRestore();
    setRefreshKey((k) => k + 1);
    // The DELETE can outlive a session switch: this callback's captured
    // selectedSession is from the delete click. Read the latest selection
    // and only fall back to the empty composer when the user is still on
    // the deleted session at the moment removal completes.
    const active = selectedSessionRef.current;
    if (active?.id === sessionId) {
      clearTabOpenSession(sessionId);
      const cwd = active.cwd;
      const draftId = randomId();
      setNewSessionDraftId(draftId);
      activeNewSessionDraftKeyRef.current = cwd ? `new:${draftId}:${cwd}` : null;
      setSelectedSession(null);
      setNewSessionCwd(cwd ?? null);
      setSessionKey((k) => k + 1);
      clearSessionView();
      closeSessionPanels();
      router.replace(cwd ? `?cwd=${encodeURIComponent(cwd)}` : (typeof window !== "undefined" ? window.location.pathname : "/"), { scroll: false });
    }
  }, [activeNewSessionDraftKeyRef, clearSessionView, closeSessionPanels, invalidateWorkspaceRestore, router, selectedSessionRef, setNewSessionCwd, setNewSessionDraftId, setRefreshKey, setSelectedSession, setSessionKey]);

  return { handleSessionCreated, handleSessionForked, handleInitialRestoreDone, handleSessionDeleted };
}
