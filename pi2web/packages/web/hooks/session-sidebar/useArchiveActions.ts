// Into and out of the archive: a family's pin, archiving families (one row,
// a project's older sessions) and restoring them, each with an Undo toast,
// and the archive view itself.
import { useCallback, type Dispatch, type SetStateAction } from "react";
import { chunkForSessionUiRequests } from "@pi2web/shared/ui-state-apply";
import type { SessionUiFlagsSnapshot, SessionUiStateRequest } from "@pi2web/shared/ui-state";
import { useI18n } from "@/hooks/useI18n";
import type { SessionFamily } from "@/lib/sessions/session-family";
import { familyIds } from "@/lib/session-tree/families";
import { sessionRowTitle, toastTitle } from "@/lib/session-tree/title";
import { saveArchiveCollapsed } from "@/lib/session-sidebar/sidebar-prefs";
import type { FocusAfterCommit } from "./useFocusAfterCommit";
import type { SidebarFocus } from "./useSidebarFocus";
import type { SidebarPanels } from "./useSidebarPanels";
import type { SidebarPrefs } from "./useSidebarPrefs";
import type { ShowToast } from "./useSidebarToasts";
import type { UnreadMarksState } from "./useUnreadMarks";

interface Options {
  applyUiState: (request: SessionUiStateRequest) => Promise<boolean>;
  snapshotUiState: (ids: readonly string[]) => SessionUiFlagsSnapshot[];
  unread: UnreadMarksState;
  restoreUnread: (entries: ReadonlyArray<readonly [string, number]>) => void;
  runningSessionIds: Set<string>;
  prefs: SidebarPrefs;
  panels: SidebarPanels;
  focus: SidebarFocus;
  closeMenu: () => void;
  setSessionSearchOpen: Dispatch<SetStateAction<boolean>>;
  revealArchiveProject: (projectKey: string) => void;
  showToast: ShowToast;
  focusAfterCommit: FocusAfterCommit;
}

export function useArchiveActions({
  applyUiState,
  snapshotUiState,
  unread,
  restoreUnread,
  runningSessionIds,
  prefs,
  panels,
  focus,
  closeMenu,
  setSessionSearchOpen,
  revealArchiveProject,
  showToast,
  focusAfterCommit,
}: Options) {
  const { t } = useI18n();
  const { unreadMarks, setUnreadMarks, unreadSessionIds } = unread;
  const { archiveCollapsed, setArchiveCollapsed } = prefs;
  const { setArchiveView, switchTab } = panels;
  const { familyRowButton } = focus;

  // With `projectKey` (a group menu's "View archived") that project's header
  // goes to the top of the archive, unfolded if it was; the other projects
  // stay as they were.
  const openArchiveView = useCallback((projectKey?: string) => {
    closeMenu();
    setArchiveView(true);
    // Search results would cover it.
    setSessionSearchOpen(false);
    switchTab("sessions");
    if (projectKey === undefined) return;
    if (archiveCollapsed.includes(projectKey)) {
      const next = archiveCollapsed.filter((key) => key !== projectKey);
      setArchiveCollapsed(next);
      saveArchiveCollapsed(next);
    }
    revealArchiveProject(projectKey);
  }, [archiveCollapsed, closeMenu, revealArchiveProject, setArchiveCollapsed, setArchiveView, setSessionSearchOpen, switchTab]);

  // A session family's pin and archive flags live on its root session.
  const setFamilyPinned = useCallback((family: SessionFamily, pinned: boolean) => {
    void applyUiState({ action: "set", ids: [family.root.id], pinned });
  }, [applyUiState]);

  const archiveFamilies = useCallback((families: readonly SessionFamily[]) => {
    const archivable = families.filter((family) => !family.root.transient);
    if (archivable.length === 0) return;
    const snapshot = snapshotUiState(archivable.map((family) => family.root.id));
    // Archived means dealt with: its unread markers go, and Undo brings them back.
    const memberIds = archivable.flatMap((family) => familyIds(family));
    const unreadBefore = memberIds.flatMap((id): Array<[string, number]> => {
      const at = unreadMarks.get(id);
      return at !== undefined && unreadSessionIds.has(id) ? [[id, at]] : [];
    });
    // A request carries at most MAX_SESSION_UI_IDS_PER_REQUEST families, so a
    // big "Archive sessions older than 7 days" goes in parts; the write queue
    // of useSessionUiState keeps them, and an Undo after them, in order.
    for (const part of chunkForSessionUiRequests(archivable)) {
      const ids = part.map((family) => family.root.id);
      void applyUiState({ action: "set", ids, archived: true }).then((ok) => {
        // A refused part is back in the tree (rolled back): so are its markers.
        if (ok || unreadBefore.length === 0) return;
        const partIds = new Set(part.flatMap((family) => familyIds(family)));
        restoreUnread(unreadBefore.filter(([id]) => partIds.has(id)));
      });
    }
    if (unreadBefore.length > 0) {
      setUnreadMarks((prev) => {
        const next = new Map(prev);
        for (const id of memberIds) next.delete(id);
        return next;
      });
    }
    const message = archivable.length === 1
      ? t("sidebar.archivedToast", { title: toastTitle(sessionRowTitle(archivable[0].root)) })
      : t("sidebar.archivedManyToast", { count: archivable.length });
    showToast(message, [
      {
        id: "undo",
        label: t("sidebar.undo"),
        onClick: () => {
          for (const entries of chunkForSessionUiRequests(snapshot)) {
            void applyUiState({ action: "restore", entries });
          }
          restoreUnread(unreadBefore);
          // The toast held focus; the first family back in the tree takes it.
          focusAfterCommit(() => familyRowButton(archivable[0].root.id));
        },
      },
      { id: "view", label: t("sidebar.viewArchive"), onClick: () => openArchiveView() },
    ]);
  }, [applyUiState, focusAfterCommit, familyRowButton, openArchiveView, restoreUnread, setUnreadMarks, showToast, snapshotUiState, t, unreadMarks, unreadSessionIds]);

  // The row's archive button. A running family would come straight back, so
  // it is not archived (the row offers no button for it either).
  const archiveFamily = useCallback((family: SessionFamily) => {
    if (familyIds(family).some((id) => runningSessionIds.has(id))) return;
    archiveFamilies([family]);
  }, [archiveFamilies, runningSessionIds]);

  // Out of the archive: one row's Restore, or an archive menu's Restore all
  // (in parts, as a bulk archive goes; Undo after them, in order).
  const restoreFamilies = useCallback((families: readonly SessionFamily[]) => {
    if (families.length === 0) return;
    const ids = families.map((family) => family.root.id);
    const snapshot = snapshotUiState(ids);
    for (const part of chunkForSessionUiRequests(ids)) {
      void applyUiState({ action: "set", ids: part, archived: false });
    }
    const message = families.length === 1
      ? t("sidebar.restoredToast", { title: toastTitle(sessionRowTitle(families[0].root)) })
      : t("sidebar.restoredManyToast", { count: families.length });
    showToast(message, [
      {
        id: "undo",
        label: t("sidebar.undo"),
        onClick: () => {
          for (const entries of chunkForSessionUiRequests(snapshot)) {
            void applyUiState({ action: "restore", entries });
          }
          // Back in the archive view if it is open; else the tab takes focus.
          focusAfterCommit(() => familyRowButton(families[0].root.id));
        },
      },
    ]);
  }, [applyUiState, familyRowButton, focusAfterCommit, showToast, snapshotUiState, t]);

  const restoreFamily = useCallback((family: SessionFamily) => restoreFamilies([family]), [restoreFamilies]);

  return { openArchiveView, setFamilyPinned, archiveFamilies, archiveFamily, restoreFamilies, restoreFamily };
}

export type ArchiveActions = ReturnType<typeof useArchiveActions>;
