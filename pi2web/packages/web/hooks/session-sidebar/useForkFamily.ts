import { useCallback, useRef, type Dispatch, type SetStateAction } from "react";
import { splitBeforeForkSuffix } from "@pi2web/shared/session-fork-name";
import { useI18n } from "@/hooks/useI18n";
import { forkSession } from "@/lib/api/sessions";
import { errorMessage } from "@/lib/errors";
import type { SelectSessionOptions } from "@/lib/session-sidebar/control";
import type { SessionRow } from "@/lib/session-sidebar/types";
import { sessionRowTitle, toastTitle } from "@/lib/session-tree/title";
import { forkFailureMessage } from "@/lib/session-sidebar/sidebar-actions";
import type { SessionInfo } from "@/lib/types";
import type { SessionList } from "./useSessionList";
import type { SidebarFocus } from "./useSidebarFocus";
import type { SidebarPanels } from "./useSidebarPanels";
import type { ShowToast } from "./useSidebarToasts";
import type { TreeReveal } from "./useTreeReveal";

interface Options {
  selectedSessionId: string | null;
  list: SessionList;
  setUnreadMarks: Dispatch<SetStateAction<Map<string, number>>>;
  panels: SidebarPanels;
  focus: SidebarFocus;
  openRevealFocusRef: TreeReveal["openRevealFocusRef"];
  handleSelectSessionFromList: (session: SessionInfo, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => void;
  showToast: ShowToast;
}

/**
 * Fork (the row menu's F): the server copies the family's current branch
 * into a new session beside it (POST /api/sessions/[id]/fork) and leaves
 * the source as it is, running or not.
 */
export function useForkFamily({ selectedSessionId, list, setUnreadMarks, panels, focus, openRevealFocusRef, handleSelectSessionFromList, showToast }: Options) {
  const { t } = useI18n();
  const { loadSessions, setAllSessions, serverClock } = list;
  const { archiveView, setArchiveView, sessionsPanelRef, panelScrollTopsRef } = panels;
  const { archiveCloseFocusRef } = focus;
  const selectedSessionIdRef = useRef(selectedSessionId);
  selectedSessionIdRef.current = selectedSessionId;

  // The copy opens where its row is: the archive view closes (the copy has
  // no pin or archive flag), and the open session's reveal (useTreeReveal)
  // brings its row into view (opening its group if the user collapsed it);
  // the row takes focus when it is still on the source's row (or fell to
  // the page). Called after a request and from a toast, so
  // always through openForkedRef: the newest state and AppShell's newest
  // selection handler, never a click-time closure. `fromRowKey` is the row
  // whose Fork this answers: focus may move from it, and a phone's drawer
  // stays open, since the copy looks just like its source and only the
  // sidebar (its row, the toast) tells them apart. null is the toast's Open,
  // which opens the copy as a row click does.
  const openForked = (forked: SessionInfo, fromRowKey: string | null) => {
    archiveCloseFocusRef.current = null;
    if (archiveView) {
      // The main tree's saved position would be put back over the reveal.
      const main = sessionsPanelRef.current?.querySelector(".sidebar-sessions-view .session-tree-scroll");
      if (main) panelScrollTopsRef.current.delete(main);
      setArchiveView(false);
    }
    const fromRow = fromRowKey ? `[data-row-key="${CSS.escape(fromRowKey)}"]` : null;
    openRevealFocusRef.current = {
      sessionId: forked.id,
      takeFocusFrom: (active) => (fromRow !== null && active.closest(fromRow) !== null) || active === archiveCloseFocusRef.current,
    };
    handleSelectSessionFromList(forked, undefined, undefined, { keepSidebarOpen: fromRowKey !== null });
    // The route invalidated the list: the next load has the copy.
    void loadSessions();
  };
  const openForkedRef = useRef(openForked);
  openForkedRef.current = openForked;

  // One fork per session at a time: F again on a session whose fork is under
  // way does nothing; another session's Fork goes ahead.
  const forkingIdsRef = useRef(new Set<string>());
  const forkFamily = useCallback(async (row: SessionRow) => {
    const source = row.family.root;
    if (source.transient || forkingIdsRef.current.has(source.id)) return;
    forkingIdsRef.current.add(source.id);
    const selectedAtClick = selectedSessionIdRef.current;
    try {
      const { ok, status, data } = await forkSession(source.id);
      if (!ok || !data.session) {
        const { key, params } = forkFailureMessage(data.code, data.error ?? `HTTP ${status}`);
        showToast(t(key, params));
        // Deleted elsewhere (the pi CLI, another window): its row goes.
        if (data.code === "not_found") void loadSessions();
        return;
      }
      const forked = data.session;
      // The copy's name ends in the suffix that tells it from its source: the
      // toast's ellipsis cuts the name before it, never the suffix. A copy
      // left unnamed (its source had no title) is cut as other toasts are.
      const title = sessionRowTitle(forked);
      const { head: message, tail } = splitBeforeForkSuffix(t("sidebar.forkedToast", { title }), title)
        ?? { head: t("sidebar.forkedToast", { title: toastTitle(title) }), tail: undefined };
      if (selectedSessionIdRef.current !== selectedAtClick) {
        // Another session was opened meanwhile: the user stays there. The
        // copy waits in its group, unread (so it shows beyond the group's
        // limit), and the toast offers to open it.
        setAllSessions((current) => (current.some((session) => session.id === forked.id) ? current : [forked, ...current]));
        const forkMarkedAt = serverClock.toServer();
        setUnreadMarks((prev) => new Map(prev).set(forked.id, forkMarkedAt));
        void loadSessions();
        showToast(message, [{ id: "open", label: t("sidebar.open"), onClick: () => openForkedRef.current(forked, null) }], tail);
        return;
      }
      openForkedRef.current(forked, row.key);
      showToast(message, [], tail);
    } catch (error) {
      showToast(t("sidebar.forkFailed", { error: errorMessage(error) }));
    } finally {
      forkingIdsRef.current.delete(source.id);
    }
  }, [loadSessions, serverClock, setAllSessions, setUnreadMarks, showToast, t]);

  return forkFamily;
}
