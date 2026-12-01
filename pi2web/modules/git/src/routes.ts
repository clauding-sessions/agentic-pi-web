// GET /api/git/status?cwd= (the changes view), GET /api/git/diff?cwd=&path=
// (one file), and /api/worktrees: GET ?cwd= the listing, POST { cwd, branch },
// DELETE { cwd, path, force? }. Every folder must be in the file scope, as
// for /api/files; git runs hardened (packages/git, S5).
import { lstat } from "node:fs/promises";
import { dirname } from "node:path";
import { ChosenFolders, checkListableDirectory, checkedAbsolutePath, FileError, type FileScope } from "@pi2web/files";
import { WorktreeError, addWorktree, findCurrentWorktreePath, getGitFileDiff, getGitStatus, listWorktrees, removeWorktree, type WorktreeInfo } from "@pi2web/git";
import { fail, readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { projectIdentityKey, resolveProject } from "@pi2web/session-files";
import { AddWorktreeBody, DiffQuery, RemoveWorktreeBody, StatusQuery, WorktreesQuery } from "./schemas.ts";

async function scoped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FileError) fail(error.status, error.message);
    throw error;
  }
}

/** A diffed file may be gone (a deletion): its nearest existing entry decides, never past a dangling link. */
async function checkDiffPath(scope: FileScope, filePath: string): Promise<void> {
  let candidate = checkedAbsolutePath(filePath);
  for (;;) {
    try {
      await lstat(candidate);
      if (await scope.allows(candidate)) return;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") break;
    }
    if (dirname(candidate) === candidate) break;
    candidate = dirname(candidate);
  }
  throw new FileError(403, "Access denied");
}

export function gitRoutes(app: App, ctx: ServerContext, scope: FileScope): void {
  const chosen = ChosenFolders.at(ctx.config.stateDir);

  app.get("/api/git/status", async (c) => {
    const { cwd } = readQuery(c, StatusQuery);
    c.header("Cache-Control", "no-store");
    return scoped(async () => {
      await checkListableDirectory(scope, checkedAbsolutePath(cwd));
      // A request the explorer replaced (it aborts the old fetch) stops its scan.
      return c.json(await getGitStatus(cwd, c.req.raw.signal));
    });
  });

  app.get("/api/git/diff", async (c) => {
    const { cwd, path } = readQuery(c, DiffQuery);
    return scoped(async () => {
      await checkListableDirectory(scope, checkedAbsolutePath(cwd));
      await checkDiffPath(scope, path);
      return c.json(await getGitFileDiff(cwd, path));
    });
  });

  app.get("/api/worktrees", async (c) => {
    const { cwd } = readQuery(c, WorktreesQuery);
    c.header("Cache-Control", "no-store");
    return scoped(async () => {
      await checkListableDirectory(scope, checkedAbsolutePath(cwd));
      const project = await resolveProject(cwd);
      let worktrees: WorktreeInfo[] = [];
      let isGit = true;
      try {
        worktrees = await listWorktrees(cwd);
      } catch {
        isGit = false;
      }
      // Each is a git-verified worktree of this project: browsable before it has a session.
      await chosen.addMissing(worktrees.map((w) => w.path));
      return c.json({
        projectRoot: project.projectRoot,
        projectKey: projectIdentityKey(project.projectRoot),
        isGit,
        isTopLevel: project.isTopLevel,
        currentWorktreePath: findCurrentWorktreePath(worktrees, cwd),
        worktrees,
      });
    });
  });

  app.post("/api/worktrees", async (c) => {
    const { cwd, branch } = await readJson(c, AddWorktreeBody);
    return worktreeAnswer(ctx, c, async () => {
      await checkListableDirectory(scope, checkedAbsolutePath(cwd));
      const created = await addWorktree(cwd, branch);
      await chosen.add(created.path);
      return created;
    });
  });

  app.delete("/api/worktrees", async (c) => {
    const { cwd, path, force } = await readJson(c, RemoveWorktreeBody);
    return worktreeAnswer(ctx, c, async () => {
      await checkListableDirectory(scope, checkedAbsolutePath(cwd));
      await removeWorktree(cwd, path, force === true);
      return { success: true };
    });
  });
}

/** The page reads `code`, `branch`, `worktreePath` and `dirty` beside `error`; git's own text only goes to the log. */
async function worktreeAnswer(ctx: ServerContext, c: { json(body: unknown, status?: number): Response }, work: () => Promise<unknown>): Promise<Response> {
  try {
    return c.json(await scoped(work));
  } catch (error) {
    if (!(error instanceof WorktreeError)) throw error;
    if (error.detail) ctx.log.warn(`git worktree: ${error.detail.split("\n", 1)[0] ?? ""}`);
    return c.json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...error.extra, ...(error.code === "dirty" ? { dirty: true } : {}) }, error.status);
  }
}
