import { useEffect, useMemo, useRef } from "react";
import { newSessionContextKey, withProjectAlias, type NewSessionContext, type ProjectChoice } from "@/lib/sessions/new-session-context";
import type { SidebarCwd } from "./useSidebarCwd";

/**
 * What both pickers show for this cwd: the project, its worktrees where the
 * files tab offers them (the top of a git checkout), every project. The
 * tree is rebuilt on every refresh and running poll; the bar above a fresh
 * composer hears of it only when something it shows changed.
 */
export function useNewSessionContext(
  sidebarCwd: SidebarCwd,
  projectChoiceList: ProjectChoice[],
  projectNames: Readonly<Record<string, string>> | undefined,
  onNewSessionContextChange?: (context: NewSessionContext | null) => void,
): NewSessionContext | null {
  const { selectedCwd, selectedProject, showWorktreeSwitcher } = sidebarCwd;
  const { worktreeState, currentWorktreePath } = sidebarCwd.worktrees;
  const newSessionContext = useMemo<NewSessionContext | null>(() => {
    if (!selectedCwd || !selectedProject) return null;
    const listed = showWorktreeSwitcher && worktreeState !== null;
    return {
      cwd: selectedCwd,
      project: withProjectAlias(selectedProject, projectNames),
      worktrees: listed ? worktreeState.worktrees.map(({ path, branch, isMain }) => ({ path, branch, isMain })) : null,
      currentWorktreePath: listed ? currentWorktreePath : null,
      projects: projectChoiceList,
    };
  }, [selectedCwd, selectedProject, showWorktreeSwitcher, worktreeState, currentWorktreePath, projectChoiceList, projectNames]);
  const newSessionContextRef = useRef(newSessionContext);
  newSessionContextRef.current = newSessionContext;
  const newSessionContextSignature = newSessionContextKey(newSessionContext);
  useEffect(() => {
    onNewSessionContextChange?.(newSessionContextRef.current);
  }, [newSessionContextSignature, onNewSessionContextChange]);
  return newSessionContext;
}
