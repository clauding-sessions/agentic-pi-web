// Git worktrees of a folder on this PC for the orchestrator (1.6, T12.4/3):
// listed, added and removed as on the orchestrator (@pi2web/git), but only
// where the allowed folders reach: the list keeps the worktrees inside them,
// a new one is made only when `<repo>-worktrees` lies in an allowed folder,
// and only a worktree inside them is removed.
import { resolve } from "node:path";
import { checkListableDirectory, isWithin, type FileScope } from "@pi2web/files";
import { WorktreeError, addWorktree, findCurrentWorktreePath, listWorktrees, removeWorktree, repoRoot } from "@pi2web/git";
import type { MethodParams, MethodResult } from "@pi2web/remote-protocol";
import { RequestError } from "./control-error.ts";

export class RemoteWorktrees {
  private readonly scope: FileScope;

  constructor(scope: FileScope) {
    this.scope = scope;
  }

  async list({ cwd }: MethodParams<"worktree.list">): Promise<MethodResult<"worktree.list">> {
    await checkListableDirectory(this.scope, cwd);
    let all;
    try {
      all = await listWorktrees(cwd);
    } catch {
      return { isGit: false, mainPath: null, currentPath: null, worktrees: [] };
    }
    const inside = await this.insideOnly(all.map((w) => w.path));
    const worktrees = all.filter((w) => inside.has(w.path)).slice(0, 1000);
    const main = worktrees.find((w) => w.isMain)?.path ?? null;
    return { isGit: true, mainPath: main, currentPath: findCurrentWorktreePath(worktrees, cwd), worktrees };
  }

  async add({ cwd, branch }: MethodParams<"worktree.add">): Promise<MethodResult<"worktree.add">> {
    await checkListableDirectory(this.scope, cwd);
    const base = `${resolve(await this.failing(() => repoRoot(cwd)))}-worktrees`;
    const roots = await this.scope.realRoots();
    const denied = await this.scope.realDenied();
    if (!roots.some((root) => isWithin(base, root)) || denied.some((dir) => isWithin(base, dir))) {
      throw new RequestError("not_allowed", "The worktree's folder would lie outside the allowed folders of this PC.");
    }
    return this.failing(() => addWorktree(cwd, branch));
  }

  async remove({ cwd, path, force }: MethodParams<"worktree.remove">): Promise<MethodResult<"worktree.remove">> {
    await checkListableDirectory(this.scope, cwd);
    if (!(await this.scope.allows(path))) throw new RequestError("not_allowed", "Access denied");
    await this.failing(() => removeWorktree(cwd, path, force));
    return {};
  }

  private async insideOnly(paths: readonly string[]): Promise<Set<string>> {
    const inside = new Set<string>();
    for (const path of paths) if (await this.scope.allows(path)) inside.add(path);
    return inside;
  }

  /** git's refusals as the protocol's: a dirty worktree or a taken branch is a conflict. */
  private async failing<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error;
      const code = error.status === 409 ? "conflict" : error.status === 404 ? "not_found" : "invalid_params";
      throw new RequestError(code, error.code === "dirty" ? "The worktree has changes" : error.message);
    }
  }
}
