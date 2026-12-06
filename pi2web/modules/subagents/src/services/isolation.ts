// A subagent's worktree isolation (T7.3/4): an isolated child works in a git
// worktree of its own (`<repo>-worktrees/pi-web-agent-<uuid>`, on a new branch
// of that name), removed when its run ends. Pi Web's lib/subagent-runtime.ts
// (`addWorktree`, `cleanupWorktree`; MIT, Copyright (c) 2026 agegr), on
// @pi2web/git's hardened worktree functions. Git keeps the branch with its
// commits and refuses to remove a worktree that still has changes: that one
// stays, and the parent is told where. A sandboxed child reaches the main
// repository's `.git` through the sandbox's grant (modules/sandbox).
import { randomUUID } from "node:crypto";
import { addWorktree, removeWorktree, WorktreeError } from "@pi2web/git";

export interface ChildWorktree {
  path: string;
  branch: string;
}

/** A new worktree for a child of `cwd`, or why none could be made (the parent's model reads it). */
export async function createChildWorktree(cwd: string): Promise<ChildWorktree | string> {
  try {
    return await addWorktree(cwd, `pi-web-agent-${randomUUID()}`);
  } catch (error) {
    const reason = error instanceof WorktreeError ? error.message : "git could not create the worktree";
    return `Worktree isolation failed: ${reason}. It needs the session folder to be in a git repository.`;
  }
}

/** Removes the worktree without force; the reason it stays, when git refuses. */
export async function removeChildWorktree(parentCwd: string, path: string): Promise<string | undefined> {
  try {
    await removeWorktree(parentCwd, path, false);
    return undefined;
  } catch (error) {
    const reason = error instanceof WorktreeError ? error.detail || error.message : error instanceof Error ? error.message : String(error);
    return `Worktree retained at ${path}: ${reason}`.slice(0, 4_000);
  }
}
