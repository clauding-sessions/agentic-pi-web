// Opening a listed session and starting a new one: from the list, a group's
// "+", the toolbar's New, the files' picker, and through the handle the bar
// above a fresh composer moves the sidebar with (SessionSidebarControl).
import { useCallback, useImperativeHandle, useRef, type Ref } from "react";
import { newSessionTargetForProject, type NewSessionOptions, type NewSessionTarget } from "@/lib/new-session-context";
import type { SessionFamily } from "@/lib/session-family";
import type { SelectSessionOptions, SessionSidebarControl } from "@/lib/session-sidebar/control";
import type { SidebarProject } from "@/lib/session-tree/types";
import type { SessionInfo } from "@/lib/types";
import type { FolderPicker } from "./useFolderPicker";
import type { SessionList } from "./useSessionList";
import type { SidebarCwd } from "./useSidebarCwd";

/** Temporary id for a session that does not exist yet: pi is spawned lazily
 *  when the user sends the first message, so no backend call is needed. */
function createTempSessionId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

interface Options {
  controlRef?: Ref<SessionSidebarControl>;
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => void;
  onSelectSideChat: (session: SessionInfo) => void;
  onNewSession?: (sessionId: string, cwd: string, projectKey?: string | null, options?: NewSessionOptions) => void;
  list: SessionList;
  sidebarCwd: SidebarCwd;
  folderPicker: FolderPicker;
  closeMenu: () => void;
}

export function useSessionOpening({ controlRef, selectedSessionId, onSelectSession, onSelectSideChat, onNewSession, list, sidebarCwd, folderPicker, closeMenu }: Options) {
  const { allSessions, setAllSessions } = list;
  const { selectedCwd, setSelectedCwd, setValidatedProject } = sidebarCwd;
  const { createWorktree, refreshWorktrees } = sidebarCwd.worktrees;
  const { openFolderForNewSession, openDefaultDirectoryForNewSession } = folderPicker;

  // The files tab's picks move the sidebar's cwd, with the identity the
  // picker read from the project list or the worktree listing: a pinned
  // project without sessions keeps its server key, as in startNewSessionIn.
  const handleFilesPick = useCallback(({ cwd, projectKey, projectRoot }: NewSessionTarget) => {
    if (projectKey && projectRoot) setValidatedProject({ cwd, root: projectRoot, key: projectKey });
    setSelectedCwd(cwd);
  }, [setSelectedCwd, setValidatedProject]);

  // Clicking a session moves the effective cwd to that session's worktree.
  // Done on the click path (not via the selectedCwd prop sync) so it also
  // works when the prop value won't change — e.g. re-clicking the already
  // open session after manually switching worktrees.
  const handleSelectSessionFromList = useCallback((s: SessionInfo, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => {
    setAllSessions((current) => current.some((session) => session.id === s.id) ? current : [s, ...current]);
    if (s.cwd) setSelectedCwd(s.cwd);
    onSelectSession(s, false, entryId, blockIndex, options);
  }, [onSelectSession, setAllSessions, setSelectedCwd]);

  const handleSelectFamily = useCallback((family: SessionFamily) => {
    handleSelectSessionFromList(family.root);
  }, [handleSelectSessionFromList]);

  // Every "new session" goes through here. The cwd moves first, on the click
  // path like a session pick, and the shell gets the target's project so it
  // adopts it up front: a session in another project closes the previous
  // project's file tabs instead of being mistaken for identity hydration.
  const startNewSessionIn = useCallback(({ cwd, projectKey, projectRoot, carryComposer }: NewSessionTarget) => {
    // A worktree without sessions has no other source of identity yet.
    if (projectKey && projectRoot) setValidatedProject({ cwd, root: projectRoot, key: projectKey });
    setSelectedCwd(cwd);
    onNewSession?.(createTempSessionId(), cwd, projectKey, carryComposer ? { carryComposer: true } : undefined);
  }, [onNewSession, setSelectedCwd, setValidatedProject]);
  // The handle below is made once: it calls the newest closure.
  const startNewSessionInRef = useRef(startNewSessionIn);
  startNewSessionInRef.current = startNewSessionIn;

  const openSessionRef = useRef<(sessionId: string) => boolean>(() => false);
  openSessionRef.current = (sessionId) => {
    const session = allSessions.find((item) => item.id === sessionId);
    if (!session) return false;
    if (session.relation?.kind === "side" && session.id !== selectedSessionId) onSelectSideChat(session);
    else handleSelectSessionFromList(session);
    return true;
  };

  useImperativeHandle(controlRef, () => ({
    startNewSessionIn: (target) => startNewSessionInRef.current(target),
    openSession: (sessionId) => openSessionRef.current(sessionId),
    openFolderForNewSession,
    openDefaultDirectoryForNewSession,
    refreshWorktrees,
    createWorktree,
  }), [createWorktree, openDefaultDirectoryForNewSession, openFolderForNewSession, refreshWorktrees]);

  // Header "+": a new session in the sidebar's current cwd (worktree).
  const handleNewSession = useCallback(() => {
    if (!selectedCwd) return;
    startNewSessionIn({ cwd: selectedCwd });
  }, [selectedCwd, startNewSessionIn]);

  // A group's "+": a new session at once. The current project starts in the
  // sidebar's worktree, another one in its root (the main checkout); the bar
  // above the fresh composer picks another worktree. The group's own key and
  // root go along, so a worktree is never taken for another project, and a
  // pinned project without sessions keeps its server identity.
  const handleGroupNew = useCallback((project: SidebarProject) => {
    closeMenu();
    startNewSessionIn(newSessionTargetForProject(project, selectedCwd));
  }, [closeMenu, selectedCwd, startNewSessionIn]);

  return { handleFilesPick, handleSelectSessionFromList, handleSelectFamily, handleNewSession, handleGroupNew };
}
