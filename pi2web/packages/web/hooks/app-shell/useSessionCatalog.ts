// The sessions the page knows: the sidebar's list as it last reported it, the session the main chat
// shows, its family (subagents and side chats), and which sessions run. `refreshKey` asks the
// sidebar to load its list again.

import { useCallback, useMemo, useRef, useState } from "react";
import { mergeCatalogRow } from "@/lib/sessions/session-catalog";
import { getSessionFamily } from "@/lib/sessions/session-family";
import type { SessionInfo } from "@/lib/types";

export function useSessionCatalog() {
  const [selectedSession, setSelectedSession] = useState<SessionInfo | null>(null);
  // Latest selection readable from async callbacks whose captured state is
  // stale (e.g. a delete that completes after the user navigated away).
  const selectedSessionRef = useRef(selectedSession);
  selectedSessionRef.current = selectedSession;
  const [sessionCatalog, setSessionCatalog] = useState<SessionInfo[]>([]);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const handleSessionsChange = useCallback((sessions: SessionInfo[]) => {
    setSessionCatalog(sessions);
    setCatalogLoaded(true);
    // The sidebar hydrates metadata after the selected session has already
    // mounted. Merge that update into the active session without changing the
    // ChatWindow key or restarting its history load.
    setSelectedSession((current) => {
      if (!current) return current;
      const refreshed = sessions.find((session) => session.id === current.id);
      return refreshed ? mergeCatalogRow(current, refreshed) : current;
    });
  }, []);
  const sessionsWithSelection = useMemo(() => {
    if (!selectedSession) return sessionCatalog;
    return [
      ...sessionCatalog.filter((session) => session.id !== selectedSession.id),
      selectedSession,
    ];
  }, [selectedSession, sessionCatalog]);
  const activeSessionFamily = useMemo(
    () => getSessionFamily(sessionsWithSelection, selectedSession?.id),
    [selectedSession?.id, sessionsWithSelection],
  );

  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const handleRunningSessionIdsChange = useCallback((ids: Set<string>) => {
    setRunningSessionIds((previous) => {
      if (previous.size === ids.size && [...ids].every((id) => previous.has(id))) return previous;
      return ids;
    });
  }, []);

  return {
    selectedSession,
    setSelectedSession,
    selectedSessionRef,
    sessionCatalog,
    setSessionCatalog,
    catalogLoaded,
    handleSessionsChange,
    sessionsWithSelection,
    activeSessionFamily,
    runningSessionIds,
    handleRunningSessionIdsChange,
    refreshKey,
    setRefreshKey,
  };
}
