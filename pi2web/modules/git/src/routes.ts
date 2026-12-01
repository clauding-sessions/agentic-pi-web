// The changes view (`/api/git/status`, `/api/git/diff`) and a project's
// worktrees (`/api/worktrees`). Folders pass the same allow-list as
// /api/files; every git call is hardened (packages/git, PLAN §8 E20).
import { existsSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { dirname } from "node:path";
import { hasParentDirectorySegment, type FileAccess } from "@pi2web/files";
import {
  WorktreeBranchInUseError,
  WorktreeDirtyError,
  WorktreeError,
  addWorktree,
  findCurrentWorktreePath,
  getGitFileDiff,
  getGitStatus,
  listWorktrees,
  removeWorktree,
  type WorktreeInfo,
} from "@pi2web/git";
import { invalidateProjectCache, projectIdentityKey, resolveProject } from "@pi2web/session-files";
import { fail, readJson, readQuery, type App } from "@pi2web/server";
import { AddWorktreeBody, DiffQuery, RemoveWorktreeBody, StatusQuery, WorktreesQuery } from "./schemas.ts";

/** A folder inside the allow-list, lexically and after resolving links. */
async function allowedFolder(access: FileAccess, cwd: string): Promise<void> {
  if (!(await access.allows(cwd)) || !(await access.allowsExisting(cwd))) fail(403, "Access denied");
}

/**
 * A deleted file (and its folders) may be gone: the nearest existing entry is
 * checked, never past a dangling link or an access error.
 */
async function allowedDiffPath(access: FileAccess, filePath: string): Promise<boolean> {
  if (hasParentDirectorySegment(filePath)) return false;
  for (let candidate = filePath; await access.allows(candidate); candidate = dirname(candidate)) {
    try {
      await lstat(candidate);
      return access.allowsExisting(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
    if (dirname(candidate) === candidate) return false;
  }
  return false;
}

export function gitRoutes(app: App, access: FileAccess): void {
  app.get("/api/git/status", async (c) => {
    const { cwd } = readQuery(c, StatusQuery);
    if (!(await access.allows(cwd))) fail(403, "Access denied");
    const found = await lstat(cwd).catch(() => undefined);
    if (!found) fail(404, "Directory not found");
    await allowedFolder(access, cwd);
    // A request the explorer replaced (it aborts the old fetch) stops its scan.
    return c.json(await getGitStatus(cwd, c.req.raw.signal));
  });

  app.get("/api/git/diff", async (c) => {
    const { cwd, path } = readQuery(c, DiffQuery);
    // The file as well as the folder: a link inside a repository could name an outside file.
    await allowedFolder(access, cwd);
    if (!(await allowedDiffPath(access, path))) fail(403, "Access denied");
    return c.json(await getGitFileDiff(cwd, path));
  });
}

export function worktreeRoutes(app: App, access: FileAccess): void {
  app.get("/api/worktrees", async (c) => {
    const { cwd } = readQuery(c, WorktreesQuery);
    await allowedFolder(access, cwd);
    const project = await resolveProject(cwd);
    let worktrees: WorktreeInfo[] = [];
    let currentWorktreePath: string | null = null;
    let isGit = true;
    try {
      worktrees = await listWorktrees(existsSync(cwd) ? cwd : project.projectRoot);
      currentWorktreePath = findCurrentWorktreePath(worktrees, cwd);
    } catch {
      isGit = false;
    }
    // Each listed path is a worktree git verified for this project: browsable
    // before it has a session (a grant does not outlive the server).
    for (const worktree of worktrees) access.grant(worktree.path);
    return c.json({ projectRoot: project.projectRoot, projectKey: projectIdentityKey(project.projectRoot), isGit, isTopLevel: project.isTopLevel, currentWorktreePath, worktrees });
  });

  app.post("/api/worktrees", async (c) => {
    const { cwd, branch } = await readJson(c, AddWorktreeBody);
    await allowedFolder(access, cwd);
    try {
      const result = await addWorktree(cwd, branch);
      access.grant(result.path);
      invalidateProjectCache();
      return c.json(result);
    } catch (error) {
      if (error instanceof WorktreeBranchInUseError) {
        const code = error.missing ? "branch_worktree_missing" : "branch_in_use";
        return c.json({ error: error.message, code, branch: error.branch, worktreePath: error.worktreePath }, 409);
      }
      if (error instanceof WorktreeError) fail(error.status, error.message);
      throw error;
    }
  });

  app.delete("/api/worktrees", async (c) => {
    const { cwd, path, force } = await readJson(c, RemoveWorktreeBody);
    await allowedFolder(access, cwd);
    try {
      await removeWorktree(cwd, path, force === true);
      invalidateProjectCache();
      return c.json({ success: true });
    } catch (error) {
      // A removal git refuses without --force: the UI asks before retrying with it.
      if (error instanceof WorktreeDirtyError) return c.json({ error: error.message, dirty: true }, 409);
      if (error instanceof WorktreeError) return c.json({ error: error.message, dirty: false }, 400);
      throw error;
    }
  });
}
