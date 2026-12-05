// GET /api/git/status?cwd= (the changes view), GET /api/git/diff?cwd=&path=
// (one file), and /api/worktrees: GET ?cwd= the listing, POST { cwd, branch },
// DELETE { cwd, path, force? }.
import { FileError } from "@pi2web/files";
import { WorktreeError } from "@pi2web/git";
import { fail, readJson, readQuery, type App, type Logger } from "@pi2web/server";
import type { GitService } from "../services/git-service.ts";
import { AddWorktreeBody, DiffQuery, RemoveWorktreeBody, StatusQuery, WorktreesQuery } from "../models/schemas.ts";

export function gitRoutes(app: App, git: GitService, log: Logger): void {
  app.get("/api/git/status", async (c) => {
    const { cwd } = readQuery(c, StatusQuery);
    c.header("Cache-Control", "no-store");
    return c.json(await answerFileErrors(() => git.status(cwd, c.req.raw.signal)));
  });

  app.get("/api/git/diff", async (c) => {
    const { cwd, path } = readQuery(c, DiffQuery);
    return c.json(await answerFileErrors(() => git.diff(cwd, path)));
  });

  app.get("/api/worktrees", async (c) => {
    const { cwd } = readQuery(c, WorktreesQuery);
    c.header("Cache-Control", "no-store");
    return c.json(await answerFileErrors(() => git.worktrees(cwd)));
  });

  app.post("/api/worktrees", async (c) => {
    const { cwd, branch } = await readJson(c, AddWorktreeBody);
    return worktreeAnswer(c, log, () => git.addWorktree(cwd, branch));
  });

  app.delete("/api/worktrees", async (c) => {
    const { cwd, path, force } = await readJson(c, RemoveWorktreeBody);
    return worktreeAnswer(c, log, async () => {
      await git.removeWorktree(cwd, path, force === true);
      return { success: true };
    });
  });
}

async function answerFileErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FileError) fail(error.status, error.message);
    throw error;
  }
}

/** The page reads `code`, `branch`, `worktreePath` and `dirty` beside `error`; git's own text only goes to the log. */
async function worktreeAnswer(c: { json(body: unknown, status?: number): Response }, log: Logger, work: () => Promise<unknown>): Promise<Response> {
  try {
    return c.json(await answerFileErrors(work));
  } catch (error) {
    if (!(error instanceof WorktreeError)) throw error;
    if (error.detail) log.warn(`git worktree: ${error.detail.split("\n", 1)[0] ?? ""}`);
    return c.json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...error.extra, ...(error.code === "dirty" ? { dirty: true } : {}) }, error.status);
  }
}
