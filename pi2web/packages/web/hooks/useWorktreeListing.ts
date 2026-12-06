// The git worktrees of the sidebar's cwd (components/SessionSidebar.tsx): the listing, refetched when the cwd moves or
// on request, the checkout in use, and creating or removing a checkout for the project and worktree pickers.

import { useCallback, useLayoutEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { WorktreeRemoval } from "@/hooks/useWorktreeMenu";
import { createWorktree as createWorktreeIn, readWorktrees, removeWorktree as removeWorktreeIn } from "@/lib/api/folders";
import { shortenPath } from "@/lib/files/display-path";
import type { ProjectChoice, WorktreeChoice } from "@/lib/sessions/new-session-context";
import { worktreeCreateFailure } from "@/lib/session-sidebar/sidebar-actions";
import { rememberCwdGitStatus } from "@/lib/session-sidebar/sidebar-prefs";
import { errorMessage } from "@/lib/errors";

/** The worktree listing for the sidebar's cwd. */
export interface WorktreeListing {
  /** The cwd this data was fetched for — guards against stale responses */
  forCwd: string;
  projectRoot: string;
  /** Stable server-computed identity; never derive OS path semantics here. */
  projectKey: string;
  isGit: boolean;
  /** False when forCwd is a repo subdirectory — the switcher is hidden there
   *  because subdir sessions keep their own project identity */
  isTopLevel: boolean;
  /** Canonical path of the checkout containing forCwd, resolved server-side. */
  currentWorktreePath: string | null;
  worktrees: WorktreeChoice[];
}

interface WorktreeListingOptions {
  selectedCwd: string | null;
  setSelectedCwd: (cwd: string) => void;
  /** The sidebar's refresh: a bump lists again. */
  refreshKey: number | undefined;
  /** Folders the listing last found outside any git repository, kept up to date here. */
  nonGitCwds: Set<string>;
}

export function useWorktreeListing({ selectedCwd, setSelectedCwd, refreshKey, nonGitCwds }: WorktreeListingOptions) {
  const { t } = useI18n();
  const [worktreeState, setWorktreeState] = useState<WorktreeListing | null>(null);
  const [worktreeLoadingCwd, setWorktreeLoadingCwd] = useState<string | null>(null);
  // Load worktrees for the current effective cwd
  const [wtRefreshKey, setWtRefreshKey] = useState(0);
  useLayoutEffect(() => {
    if (!selectedCwd) {
      setWorktreeState(null);
      setWorktreeLoadingCwd(null);
      return;
    }
    let cancelled = false;
    setWorktreeLoadingCwd(selectedCwd);
    readWorktrees(selectedCwd)
      .then((d) => {
        if (cancelled) return;
        setWorktreeLoadingCwd(null);
        if (d.error || !d.projectRoot) {
          setWorktreeState(null);
          return;
        }
        if (d.isGit) nonGitCwds.delete(selectedCwd);
        else nonGitCwds.add(selectedCwd);
        rememberCwdGitStatus(selectedCwd, Boolean(d.isGit));
        setWorktreeState({
          forCwd: selectedCwd,
          projectRoot: d.projectRoot,
          projectKey: d.projectKey ?? d.projectRoot,
          isGit: d.isGit ?? false,
          isTopLevel: d.isTopLevel ?? false,
          currentWorktreePath: d.currentWorktreePath ?? null,
          worktrees: d.worktrees ?? [],
        });
      })
      .catch(() => {
        if (!cancelled) {
          setWorktreeLoadingCwd(null);
          setWorktreeState(null);
        }
      });
    return () => { cancelled = true; };
  }, [selectedCwd, wtRefreshKey, refreshKey, nonGitCwds]);

  // Prefer an exact UI selection while a refetch is in flight. Once the
  // response catches up, the server-resolved path handles Windows case and
  // separator differences without teaching the browser OS path semantics.
  const currentWorktree = worktreeState
    ? worktreeState.worktrees.find((worktree) => worktree.path === selectedCwd)
      ?? (worktreeState.forCwd === selectedCwd && worktreeState.currentWorktreePath
        ? worktreeState.worktrees.find((worktree) => worktree.path === worktreeState.currentWorktreePath)
        : undefined)
      ?? worktreeState.worktrees.find((worktree) => worktree.isMain)
    : undefined;
  const currentWorktreePath = currentWorktree?.path ?? null;

  // Both pickers create through here: the worktree is listed at once, so
  // projectFor() keeps it in the project before the refetch lands, and
  // listed even when nobody moves there. The picker moves there itself.
  const createWorktree = useCallback(async (project: ProjectChoice, branch: string): Promise<{ path: string } | { error: string }> => {
    try {
      const { ok, status, data } = await createWorktreeIn(project.root, branch);
      if (!ok || data.error || !data.path) {
        const failure = worktreeCreateFailure(data, status);
        return "key" in failure
          ? { error: t(failure.key, { ...failure.params, path: shortenPath(failure.params.path) }) }
          : failure;
      }
      const path = data.path;
      setWorktreeState((prev) => (prev && prev.projectKey === project.key && !prev.worktrees.some((worktree) => worktree.path === path)
        ? { ...prev, worktrees: [...prev.worktrees, { path, branch, isMain: false }] }
        : prev));
      setWtRefreshKey((k) => k + 1);
      return { path };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }, [t]);

  // The files tab's remove button. A checkout with changes answers "dirty",
  // and the picker asks before retrying with force.
  const removeWorktree = useCallback(async (project: ProjectChoice, path: string, force: boolean): Promise<WorktreeRemoval> => {
    try {
      const { ok, status, data } = await removeWorktreeIn(project.root, path, force);
      if (!ok) {
        if (data.dirty && !force) return "dirty";
        return { error: data.error ?? `HTTP ${status}` };
      }
      if (currentWorktreePath === path) setSelectedCwd(project.root);
      setWtRefreshKey((k) => k + 1);
      return "removed";
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }, [currentWorktreePath, setSelectedCwd]);

  const refreshWorktrees = useCallback(() => setWtRefreshKey((k) => k + 1), []);

  return { worktreeState, worktreeLoadingCwd, currentWorktreePath, createWorktree, removeWorktree, refreshWorktrees };
}
