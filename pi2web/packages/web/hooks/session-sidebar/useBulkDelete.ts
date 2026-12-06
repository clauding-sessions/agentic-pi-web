// What the menus do with many families at once: a project's "Delete all
// sessions…" and "Archive sessions older than 7 days", and the archive's
// deletes (a header's ⋯, the archive bar's two).
import { useCallback, useRef } from "react";
import { useI18n } from "@/hooks/useI18n";
import { deleteProjectSessions } from "@/lib/api/sessions";
import { clearDraft } from "@/lib/chat-input/draft-store";
import { archivedFamilyIds, familiesToArchive, familiesToDelete } from "@/lib/session-tree/archive";
import type { SidebarProject } from "@/lib/session-tree/types";
import { ARCHIVE_OLDER_THAN_MS, ARCHIVED_DELETE_AFTER_MS, type ArchiveDeleteScope } from "@/lib/session-sidebar/menu";
import type { ArchiveActions } from "./useArchiveActions";
import type { FocusAfterCommit } from "./useFocusAfterCommit";
import type { LoadSessions } from "./useSessionList";
import type { SidebarFocus } from "./useSidebarFocus";
import type { ShowToast } from "./useSidebarToasts";
import type { SidebarTree } from "./useSidebarTree";

interface Options {
  tree: SidebarTree;
  focus: SidebarFocus;
  archiveFamilies: ArchiveActions["archiveFamilies"];
  closeMenu: () => void;
  loadSessions: LoadSessions;
  onSessionDeleted?: (sessionId: string) => void;
  showToast: ShowToast;
  focusAfterCommit: FocusAfterCommit;
}

export function useBulkDelete({ tree, focus, archiveFamilies, closeMenu, loadSessions, onSessionDeleted, showToast, focusAfterCommit }: Options) {
  const { t } = useI18n();
  const { treeSelectionInput, familyByRootId } = tree;
  const { groupHeaderButton, archiveHeaderButton } = focus;

  const familiesOf = useCallback((ids: readonly string[]) => ids.flatMap((id) => {
    const family = familyByRootId.get(id);
    return family ? [family] : [];
  }), [familyByRootId]);

  const archiveOlderSessions = useCallback((project: SidebarProject) => {
    archiveFamilies(familiesOf(familiesToArchive(treeSelectionInput, project.key, ARCHIVE_OLDER_THAN_MS, Date.now())));
  }, [archiveFamilies, familiesOf, treeSelectionInput]);

  const deletingRunsRef = useRef(new Set<string>());
  const deleteFamilyIds = useCallback(async (runKey: string, ids: readonly string[], focusTarget: () => HTMLElement | null) => {
    closeMenu();
    if (ids.length === 0 || deletingRunsRef.current.has(runKey)) return;
    deletingRunsRef.current.add(runKey);
    showToast(t("sidebar.deletingSessions"));
    try {
      const outcome = await deleteProjectSessions(ids);
      for (const id of outcome.deleted) {
        clearDraft(id);
        onSessionDeleted?.(id);
      }
      // A group goes with its last session (in the tree, unless it is
      // current or pinned): focus that fell to the page with it moves on.
      void loadSessions().then(() => focusAfterCommit(focusTarget));
      if (outcome.error !== null) {
        showToast(t("sidebar.deleteFailed", { error: outcome.error }));
        return;
      }
      const count = outcome.deletedRoots.length;
      const parts = [count === 1 ? t("sidebar.deletedOneToast") : t("sidebar.deletedManyToast", { count })];
      if (outcome.running.length > 0) parts.push(t("sidebar.keptRunningToast", { count: outcome.running.length }));
      showToast(parts.join(" · "));
    } finally {
      deletingRunsRef.current.delete(runKey);
    }
  }, [closeMenu, focusAfterCommit, loadSessions, onSessionDeleted, showToast, t]);

  const deleteAllProjectSessions = useCallback((project: SidebarProject) => {
    const { ids } = familiesToDelete(treeSelectionInput, project.key);
    void deleteFamilyIds(`project:${project.key}`, ids, () => groupHeaderButton(project.key));
  }, [deleteFamilyIds, groupHeaderButton, treeSelectionInput]);

  // The archive's own menus: a project header's ⋯ (Restore all, Delete
  // all…) and the bar's (fold every project, Restore all, the two deletes).
  // Their counts are live; Restore and Delete take what is archived when
  // chosen. An archived family never runs, so nothing is kept back.
  const archiveDeleteIds = useCallback((scope: ArchiveDeleteScope | { projectKey: string }) => archivedFamilyIds(
    treeSelectionInput,
    scope === "all" ? {} : scope === "old" ? { archivedBefore: Date.now() - ARCHIVED_DELETE_AFTER_MS } : scope,
  ), [treeSelectionInput]);

  const deleteArchived = useCallback((scope: ArchiveDeleteScope | { projectKey: string }) => {
    const ids = archiveDeleteIds(scope);
    const runKey = typeof scope === "string" ? `archive:${scope}` : `archive-project:${scope.projectKey}`;
    void deleteFamilyIds(runKey, ids, () => (typeof scope === "string" ? archiveHeaderButton(null) : archiveHeaderButton(scope.projectKey)));
  }, [archiveDeleteIds, archiveHeaderButton, deleteFamilyIds]);

  return { familiesOf, archiveOlderSessions, deleteAllProjectSessions, archiveDeleteIds, deleteArchived };
}

export type BulkDelete = ReturnType<typeof useBulkDelete>;
