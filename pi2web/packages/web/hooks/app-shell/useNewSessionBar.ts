// The bar above a fresh composer (NewSessionContextBar): the sidebar reports what it shows and
// carries out its moves, which remount the composer. Only a fresh composer moves, and only
// somewhere else: the folder in use would remount it for nothing. The control the move came from
// takes focus in the bar of the new composer.

import { useCallback, useRef, useState, type RefObject } from "react";
import type { ProjectWorktreeControl } from "@/hooks/useWorktreeMenu";
import { contextForCwd, type NewSessionContext, type NewSessionMove, type NewSessionTarget, type ProjectChoice } from "@/lib/sessions/new-session-context";
import type { SessionSidebarControl } from "@/lib/session-sidebar/control";

export function useNewSessionBar({
  sidebarControlRef,
  newSessionBarFocusRef,
  freshComposer,
  effectiveNewSessionCwd,
}: {
  sidebarControlRef: RefObject<SessionSidebarControl | null>;
  newSessionBarFocusRef: RefObject<ProjectWorktreeControl | null>;
  /** No session is selected: the main view shows a fresh composer. */
  freshComposer: boolean;
  effectiveNewSessionCwd: string | null;
}) {
  const [sidebarNewSessionContext, setSidebarNewSessionContext] = useState<NewSessionContext | null>(null);
  // The bar's last move until the sidebar reports that cwd (a commit later),
  // so the bar of the new composer shows the target's project, and a worktree
  // it just created, from its first frame.
  const newSessionMoveRef = useRef<NewSessionMove | null>(null);
  const handleSidebarNewSessionContext = useCallback((context: NewSessionContext | null) => {
    if (context && context.cwd === newSessionMoveRef.current?.cwd) newSessionMoveRef.current = null;
    setSidebarNewSessionContext(context);
  }, []);

  const handlePickNewSessionContext = useCallback((target: NewSessionTarget, from: ProjectWorktreeControl) => {
    if (!freshComposer || !effectiveNewSessionCwd || target.cwd === effectiveNewSessionCwd) return;
    newSessionBarFocusRef.current = from;
    // A worktree just created already left its move, with the branch.
    if (target.projectKey && target.projectRoot && newSessionMoveRef.current?.cwd !== target.cwd) {
      newSessionMoveRef.current = { cwd: target.cwd, project: { key: target.projectKey, root: target.projectRoot }, branch: null };
    }
    sidebarControlRef.current?.startNewSessionIn({ ...target, carryComposer: true });
  }, [effectiveNewSessionCwd, freshComposer, newSessionBarFocusRef, sidebarControlRef]);
  // The folder picker answers later: its pick runs the newest closure, guard included.
  const pickNewSessionContextRef = useRef(handlePickNewSessionContext);
  pickNewSessionContextRef.current = handlePickNewSessionContext;
  const handleOpenFolderForNewSession = useCallback((opener: HTMLElement | null) => {
    sidebarControlRef.current?.openFolderForNewSession((target) => pickNewSessionContextRef.current(target, "project"), opener);
  }, [sidebarControlRef]);
  const handleDefaultDirectoryForNewSession = useCallback(() => {
    sidebarControlRef.current?.openDefaultDirectoryForNewSession((target) => pickNewSessionContextRef.current(target, "project"));
  }, [sidebarControlRef]);
  const handleRefreshNewSessionWorktrees = useCallback(() => {
    sidebarControlRef.current?.refreshWorktrees();
  }, [sidebarControlRef]);
  const handleCreateNewSessionWorktree = useCallback(async (project: ProjectChoice, branch: string) => {
    const control = sidebarControlRef.current;
    if (!control) throw new Error("The session sidebar is not mounted");
    const result = await control.createWorktree(project, branch);
    // The bar moves there next, before any report lists it.
    if ("path" in result) newSessionMoveRef.current = { cwd: result.path, project, branch };
    return result;
  }, [sidebarControlRef]);
  const handleNewSessionBarFocusDone = useCallback(() => {
    newSessionBarFocusRef.current = null;
  }, [newSessionBarFocusRef]);

  // The bar's props (NewSessionContextBar), or null while no fresh composer shows.
  const bar = effectiveNewSessionCwd && freshComposer ? {
    /** What the bar shows: the sidebar's report, or the move it waits for. */
    context: contextForCwd(sidebarNewSessionContext, effectiveNewSessionCwd, newSessionMoveRef.current),
    initialFocus: newSessionBarFocusRef.current,
    onInitialFocusDone: handleNewSessionBarFocusDone,
    onPick: handlePickNewSessionContext,
    onUseDefaultDirectory: handleDefaultDirectoryForNewSession,
    onOpenFolder: handleOpenFolderForNewSession,
    onRefreshWorktrees: handleRefreshNewSessionWorktrees,
    onCreateWorktree: handleCreateNewSessionWorktree,
  } : null;
  return { bar, handleSidebarNewSessionContext };
}
