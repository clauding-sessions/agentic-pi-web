// This browser's unread markers, each dated on the server's clock
// (lib/session-sidebar/unread-markers.ts): kept in storage, taken over from another tab's
// write, and dropped once a read covers them.
import { useEffect, useMemo, useState } from "react";
import type { SessionUiState } from "@pi2web/shared/ui-state";
import { loadUnreadMarks, saveUnreadMarks } from "@/lib/session-sidebar/sidebar-storage";
import { parseUnreadMarks, sameMarksOr, unreadIdsOf, UNREAD_SESSIONS_STORAGE_KEY, withoutReadMarks } from "@/lib/session-sidebar/unread-markers";

export function useUnreadMarks(readAt: SessionUiState["readAt"]) {
  const [unreadMarks, setUnreadMarks] = useState<Map<string, number>>(() => loadUnreadMarks());

  // Reads shared across browsers (#1559, lib/session-sidebar/unread-markers.ts): the rows
  // show this browser's markers that no read covers, and covered ones go.
  const unreadSessionIds = useMemo(() => unreadIdsOf(unreadMarks, readAt), [unreadMarks, readAt]);
  useEffect(() => {
    setUnreadMarks((prev) => withoutReadMarks(prev, readAt));
  }, [readAt, unreadMarks]);

  // Persist unread markers so they survive a browser refresh before the user
  // has actually opened the completed session.
  useEffect(() => {
    saveUnreadMarks(unreadMarks);
  }, [unreadMarks]);

  // Another tab's read or mark-unread of the same session: its localStorage
  // write is the only cross-tab notice there is, and the browser fires the
  // storage event only in the tabs that did not write. Without adopting the
  // written set here, a session read in the other tab keeps its dot in this
  // one, and this tab's next local write would persist the stale marker
  // again, resurrecting it everywhere after a refresh.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== UNREAD_SESSIONS_STORAGE_KEY) return;
      setUnreadMarks((prev) => sameMarksOr(prev, parseUnreadMarks(event.newValue)));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  return { unreadMarks, setUnreadMarks, unreadSessionIds };
}

export type UnreadMarksState = ReturnType<typeof useUnreadMarks>;
