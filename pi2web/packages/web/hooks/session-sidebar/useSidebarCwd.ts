// The sidebar's cwd and its project: where new sessions start and what the
// files show. It follows the selected session, is restored from the URL on
// the first load, and is reported to the app with the project's identity.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useWorktreeListing } from "@/hooks/useWorktreeListing";
import { readHome } from "@/lib/api/folders";
import { projectForCwd } from "@/lib/sessions/new-session-context";
import { getRecentProjects } from "@/lib/sessions/project-groups";
import type { ValidatedProject } from "@/lib/session-sidebar/types";
import { loadNonGitCwds } from "@/lib/session-sidebar/sidebar-prefs";
import type { SessionInfo } from "@/lib/types";
import type { ShowToast } from "./useSidebarToasts";

interface ProjectSelection {
  root: string;
  key: string;
}

interface Options {
  allSessions: SessionInfo[];
  refreshKey: number | undefined;
  /** The app's cwd (the selected session's): the sidebar follows when it changes. */
  selectedCwdProp: string | null | undefined;
  onCwdChange?: (cwd: string | null, projectRoot?: string | null, projectKey?: string | null) => void;
  initialSessionId: string | null | undefined;
  initialSessionLinked: boolean | undefined;
  skipInitialProjectSelection: boolean | undefined;
  onSelectSession: (session: SessionInfo, isRestore?: boolean) => void;
  onInitialRestoreDone?: () => void;
  showToast: ShowToast;
}

export function useSidebarCwd({
  allSessions,
  refreshKey,
  selectedCwdProp,
  onCwdChange,
  initialSessionId,
  initialSessionLinked,
  skipInitialProjectSelection,
  onSelectSession,
  onInitialRestoreDone,
  showToast,
}: Options) {
  const { t } = useI18n();
  const [selectedCwd, setSelectedCwd] = useState<string | null>(null);
  const [homeDir, setHomeDir] = useState<string>("");
  const [validatedProject, setValidatedProject] = useState<ValidatedProject | null>(null);
  // Folders the listing last found outside any git repository, loaded from
  // the browser's memory of them (after a reload too: the default dated
  // folder is one) on the first client render: while one is listed, no
  // "checking" box shows only to go and widen the project box. The server's
  // render reads none; the box shows only once a listing starts, client-side.
  const nonGitCwdsRef = useRef<Set<string> | null>(null);
  nonGitCwdsRef.current ??= new Set(loadNonGitCwds());
  const worktrees = useWorktreeListing({ selectedCwd, setSelectedCwd, refreshKey, nonGitCwds: nonGitCwdsRef.current });
  const { worktreeState, worktreeLoadingCwd } = worktrees;

  useEffect(() => {
    void readHome().then((home) => {
      if (home) setHomeDir(home);
    });
  }, []);

  const restoredRef = useRef(false);

  /** Resolve both display root and stable identity from server-provided data. */
  const projectFor = useCallback((cwd: string | null): ProjectSelection | null => (
    cwd ? projectForCwd(cwd, { validated: validatedProject, listing: worktreeState, sessions: allSessions }) : null
  ), [validatedProject, worktreeState, allSessions]);

  // The project of the sidebar's cwd: the files tab shows it, and its group in
  // the sessions tab exists even before it has a session.
  const selectedProject = useMemo(() => projectFor(selectedCwd), [projectFor, selectedCwd]);

  // A worktree/session refresh can hydrate the stable key without changing
  // cwd, so notify when either changes. The parent treats same-cwd key changes
  // as identity hydration rather than a workspace switch.
  const lastNotifiedProjectRef = useRef<{ cwd: string | null; key: string | null } | null>(null);
  useEffect(() => {
    const project = projectFor(selectedCwd);
    const previous = lastNotifiedProjectRef.current;
    if (previous?.cwd === selectedCwd && previous.key === (project?.key ?? null)) return;
    lastNotifiedProjectRef.current = { cwd: selectedCwd, key: project?.key ?? null };
    onCwdChange?.(
      selectedCwd,
      project?.root ?? null,
      project?.key ?? null,
    );
  }, [selectedCwd, onCwdChange, projectFor]);

  // Sync the worktree switcher to the selected session's cwd. Sessions of all
  // worktrees in a project share one group, so clicking a session from another
  // worktree should move the effective cwd there. Only fires when the prop
  // value changes, so a manual switcher change is not snapped back. The prop
  // goes null when the shell switches project from here; forgetting the last
  // value then lets a restored session in a worktree that was synced before
  // move the cwd again, so the files tab shows the checkout the chat uses.
  const lastSyncedCwdPropRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedCwdProp) {
      lastSyncedCwdPropRef.current = null;
      return;
    }
    if (selectedCwdProp !== lastSyncedCwdPropRef.current) {
      lastSyncedCwdPropRef.current = selectedCwdProp;
      setSelectedCwd(selectedCwdProp);
    }
  }, [selectedCwdProp]);

  // Auto-select cwd and restore session from URL on first load
  useEffect(() => {
    if (allSessions.length === 0 || skipInitialProjectSelection) return;

    if (selectedCwd === null) {
      // If restoring a session, set cwd to match that session
      if (initialSessionId && !restoredRef.current) {
        restoredRef.current = true;
        const target = allSessions.find((s) => s.id === initialSessionId);
        if (target) {
          setSelectedCwd(target.cwd);
          onSelectSession(target, true);
          return;
        }
        // Session not found — notify parent so it can show the placeholder
        onInitialRestoreDone?.();
        if (initialSessionLinked) showToast(t("sidebar.sessionNotFound"));
      }
      const projects = getRecentProjects(allSessions);
      if (projects.length > 0) setSelectedCwd(projects[0].root);
    }
  }, [allSessions, selectedCwd, initialSessionId, initialSessionLinked, skipInitialProjectSelection, onSelectSession, onInitialRestoreDone, showToast, t]);

  const showWorktreeSwitcher = Boolean(
    worktreeState?.isGit
    && worktreeState.isTopLevel
    && selectedCwd
    && selectedProject?.key === worktreeState.projectKey
  );
  // A subdirectory of a git checkout keeps a disabled box saying why it has
  // no worktrees (its root has them). A folder outside any repository has
  // no worktree box at all: the project box takes the whole row.
  const worktreeGuide = selectedCwd
    && worktreeState?.isGit
    && selectedProject?.key === worktreeState.projectKey
    && !showWorktreeSwitcher
    ? {
        label: t("sidebar.openRepoRoot"),
        title: t("sidebar.openRepoRootTitle"),
      }
    : null;
  const worktreeLoading = Boolean(selectedCwd && worktreeLoadingCwd === selectedCwd);
  const inactiveWorktreeSelector = worktreeGuide
    ?? (worktreeLoading && !showWorktreeSwitcher && !(selectedCwd && nonGitCwdsRef.current?.has(selectedCwd))
      ? {
           label: t("sidebar.worktrees"),
           title: t("sidebar.checkingWorktrees"),
        }
      : null);

  return {
    selectedCwd,
    setSelectedCwd,
    setValidatedProject,
    homeDir,
    selectedProject,
    restoredRef,
    worktrees,
    showWorktreeSwitcher,
    inactiveWorktreeSelector,
  };
}

export type SidebarCwd = ReturnType<typeof useSidebarCwd>;
