// What a tree row turns into in place: a session's or a project's name
// field, a session's delete confirmation. Kept here, not in the rows, so it
// survives virtualization.
import { useCallback, useState } from "react";
import type { SessionUiStateRequest } from "@pi2web/shared/ui-state";
import { deleteSession, renameSession } from "@/lib/api/sessions";
import { clearDraft } from "@/lib/chat-input/draft-store";
import type { SessionFamily } from "@/lib/sessions/session-family";
import { sessionRowTitle } from "@/lib/session-tree/title";
import type { SidebarProject } from "@/lib/session-tree/types";
import { projectRenameRequest } from "@/lib/session-sidebar/sidebar-actions";
import type { FocusAfterCommit } from "./useFocusAfterCommit";
import type { SidebarFocus } from "./useSidebarFocus";
import type { LoadSessions } from "./useSessionList";

interface Options {
  loadSessions: LoadSessions;
  onSessionDeleted?: (sessionId: string) => void;
  applyUiState: (request: SessionUiStateRequest) => Promise<boolean>;
  focusAfterCommit: FocusAfterCommit;
  focus: SidebarFocus;
}

export function useRowEditing({ loadSessions, onSessionDeleted, applyUiState, focusAfterCommit, focus }: Options) {
  const { familyRowButton, groupHeaderButton } = focus;
  const [renamingRootId, setRenamingRootId] = useState<string | null>(null);
  const [renamingProjectKey, setRenamingProjectKey] = useState<string | null>(null);
  const [confirmDeleteRootId, setConfirmDeleteRootId] = useState<string | null>(null);

  const startRename = useCallback((family: SessionFamily) => {
    if (family.root.transient) return;
    setConfirmDeleteRootId(null);
    setRenamingRootId(family.root.id);
  }, []);

  const commitRename = useCallback(async (family: SessionFamily, renameValue: string) => {
    const session = family.root;
    const title = sessionRowTitle(session);
    const name = renameValue.trim();
    setRenamingRootId((current) => (current === session.id ? null : current));
    // No-op when unchanged: the fallback title (first message / id) isn't a
    // real stored name, so don't persist it as one. (The rename input seeds
    // from the same collapsed first message, so an untouched rename of a
    // skill-invoked session stays a no-op instead of persisting raw XML.)
    if (renameValue === title || name === (session.name ?? "")) return;
    try {
      await renameSession(session.id, name);
      void loadSessions();
    } catch {
      // ignore
    }
  }, [loadSessions]);

  const cancelRename = useCallback(() => setRenamingRootId(null), []);

  // A project's display name is pi-web's own (the UI state file): renaming
  // it never selects the project, nor moves, pins or folds its group. The
  // header's field goes as the name is saved; its toggle takes the focus.
  const startProjectRename = useCallback((project: SidebarProject) => {
    setRenamingProjectKey(project.key);
  }, []);

  const endProjectRename = useCallback((projectKey: string) => {
    setRenamingProjectKey((current) => (current === projectKey ? null : current));
    focusAfterCommit(() => groupHeaderButton(projectKey));
  }, [focusAfterCommit, groupHeaderButton]);

  const commitProjectRename = useCallback((project: SidebarProject, value: string) => {
    endProjectRename(project.key);
    const request = projectRenameRequest(project, value);
    if (request) void applyUiState(request);
  }, [applyUiState, endProjectRename]);

  const cancelProjectRename = () => {
    if (renamingProjectKey) endProjectRename(renamingProjectKey);
  };

  const performDelete = useCallback(async (family: SessionFamily) => {
    const session = family.root;
    if (session.transient) return;
    setConfirmDeleteRootId((current) => (current === session.id ? null : current));
    try {
      // The server deletes the family's subagent sessions with it.
      const deleted = await deleteSession(session.id);
      // Drafts are kept in this browser's storage: they go with their sessions.
      if (deleted) [session, ...family.subagents].forEach((member) => clearDraft(member.id));
      onSessionDeleted?.(session.id);
      void loadSessions();
    } catch {
      // The row stays; the next refresh shows what happened.
    }
  }, [loadSessions, onSessionDeleted]);

  // Only Shift skips the confirmation (Shift+click, Shift+Enter or Shift+D in the menu).
  const requestDelete = useCallback((family: SessionFamily, shiftKey: boolean) => {
    if (shiftKey) {
      void performDelete(family);
    } else {
      setRenamingRootId(null);
      setConfirmDeleteRootId(family.root.id);
    }
  }, [performDelete]);

  const cancelDelete = () => {
    const rootId = confirmDeleteRootId;
    setConfirmDeleteRootId(null);
    // Cancel goes with the confirmation: the row's own button takes focus.
    if (rootId) focusAfterCommit(() => familyRowButton(rootId));
  };

  return {
    renamingRootId,
    renamingProjectKey,
    confirmDeleteRootId,
    startRename,
    commitRename,
    cancelRename,
    startProjectRename,
    commitProjectRename,
    cancelProjectRename,
    performDelete,
    requestDelete,
    cancelDelete,
  };
}

export type RowEditing = ReturnType<typeof useRowEditing>;
