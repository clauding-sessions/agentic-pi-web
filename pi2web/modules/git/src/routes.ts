// GET /api/git/status?cwd= — the changes view; GET /api/git/diff?cwd=&path= —
// one file's diff; GET/POST/DELETE /api/worktrees — the project's worktrees.
// Every folder and file passes the file API's check (allowed folders, real
// paths); every git command runs hardened (packages/git, S5).
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { FileAccessError, accessDenied, sessionFileRoots } from "@pi2web/file-access";
import {
  WorktreeBranchInUseError,
  WorktreeError,
  addWorktree,
  currentWorktreePath,
  gitFileDiff,
  gitStatus,
  listWorktrees,
  removalRequiresForce,
  removeWorktree,
} from "@pi2web/git";
import { readJson, readQuery, type App, type ServerContext } from "@pi2web/server";
import { projectIdentityKey, resolveProject } from "@pi2web/session-files";
import type { Context } from "hono";
import { AddWorktreeBody, DiffQuery, RemoveWorktreeBody, StatusQuery, WorktreesQuery } from "./schemas.ts";

async function answer(c: Context, handler: () => Promise<Response>): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof FileAccessError) return c.json({ error: error.message }, error.status);
    throw error;
  }
}

export function gitRoutes(app: App, ctx: ServerContext): void {
  const roots = sessionFileRoots(ctx);

  /** An existing folder inside the allowed folders (its real path checked, not returned). */
  const folder = async (cwd: string) => {
    if ((await roots.locate(cwd)) === undefined) throw accessDenied();
    const s = await stat(cwd).catch(() => undefined);
    if (!s) throw new FileAccessError(404, "Directory not found");
    if (!s.isDirectory()) throw new FileAccessError(400, "Not a directory");
  };

  app.get("/api/git/status", (c) =>
    answer(c, async () => {
      const { cwd } = readQuery(c, StatusQuery);
      await folder(cwd);
      // A request the explorer replaced (it aborts the old fetch) stops its scan.
      return c.json(await gitStatus(cwd, c.req.raw.signal));
    }),
  );

  app.get("/api/git/diff", (c) =>
    answer(c, async () => {
      const { cwd, path } = readQuery(c, DiffQuery);
      await folder(cwd);
      // The file as well: a link inside the repository could name a file outside. A deleted
      // file is placed by its nearest existing folder.
      if ((await roots.locate(path)) === undefined) throw accessDenied();
      return c.json(await gitFileDiff(cwd, path));
    }),
  );

  app.get("/api/worktrees", (c) =>
    answer(c, async () => {
      const { cwd } = readQuery(c, WorktreesQuery);
      if ((await roots.locate(cwd)) === undefined) throw accessDenied();
      const project = await resolveProject(cwd);
      let worktrees: Awaited<ReturnType<typeof listWorktrees>> = [];
      let isGit = true;
      try {
        // A removed worktree's session lists its project's worktrees.
        worktrees = await listWorktrees(existsSync(cwd) ? cwd : project.projectRoot);
      } catch (error) {
        if (!(error instanceof WorktreeError)) throw error;
        isGit = false;
      }
      // git's own list: each one may be browsed before it has a session.
      for (const w of worktrees) roots.allow(w.path);
      return c.json({
        projectRoot: project.projectRoot,
        projectKey: projectIdentityKey(project.projectRoot),
        isGit,
        isTopLevel: project.isTopLevel,
        currentWorktreePath: await currentWorktreePath(worktrees, cwd),
        worktrees,
      });
    }),
  );

  app.post("/api/worktrees", (c) =>
    answer(c, async () => {
      const { cwd, branch } = await readJson(c, AddWorktreeBody);
      await folder(cwd);
      try {
        const added = await addWorktree(cwd, branch);
        roots.allow(added.path);
        return c.json(added);
      } catch (error) {
        if (error instanceof WorktreeBranchInUseError) {
          const code = error.missing ? "branch_worktree_missing" : "branch_in_use";
          return c.json({ error: error.message, code, branch: error.branch, worktreePath: error.worktreePath }, 409);
        }
        if (error instanceof WorktreeError) return c.json({ error: error.message }, 400);
        throw error;
      }
    }),
  );

  app.delete("/api/worktrees", (c) =>
    answer(c, async () => {
      const { cwd, path, force } = await readJson(c, RemoveWorktreeBody);
      await folder(cwd);
      try {
        await removeWorktree(cwd, path, force === true);
        return c.json({ success: true });
      } catch (error) {
        if (!(error instanceof WorktreeError)) throw error;
        // Dirty or with submodules: the UI asks, then retries with force.
        const dirty = removalRequiresForce(error.message);
        return c.json({ error: error.message, dirty }, dirty ? 409 : 400);
      }
    }),
  );
}
