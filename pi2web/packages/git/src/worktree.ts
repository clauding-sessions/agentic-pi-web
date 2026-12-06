// Worktrees: list, create under `<repo>-worktrees/<branch>`, remove. Every
// call takes any folder of the repository and finds its main root through the
// common git dir. Checkout runs no hook and no filter of the repository (S5).
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { GitError, runGit } from "./run.ts";

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  isMain: boolean;
}

/** A short refusal for the client; git's own text stays in `detail` for the log. */
export class WorktreeError extends Error {
  readonly status: 400 | 404 | 409;
  readonly code: string | undefined;
  readonly detail: string;
  readonly extra: Record<string, string>;
  constructor(status: WorktreeError["status"], message: string, options: { code?: string; detail?: string; extra?: Record<string, string> } = {}) {
    super(message);
    this.status = status;
    this.code = options.code;
    this.detail = options.detail ?? "";
    this.extra = options.extra ?? {};
  }
}

const realOrSelf = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const trimmed = (out: string) => out.replace(/\n+$/, "");

/**
 * The folder a repository's worktrees group under, from its common git dir:
 * the folder holding `.git`, or a bare repo a `.git` file there points at
 * (`project/.bare`). Any other bare clone is its own root. A submodule's git
 * dir names its checkout as `core.worktree`; that counts only when the
 * checkout's `.git` file points back, so a config alone never moves the root.
 */
export async function repoRootFromCommonDir(commonDir: string): Promise<string> {
  const parent = dirname(commonDir);
  if (basename(commonDir) === ".git") return parent;
  const candidates = [parent];
  try {
    const configured = trimmed(await runGit(commonDir, ["config", "--file", join(commonDir, "config"), "--get", "core.worktree"]));
    if (configured) candidates.unshift(resolve(commonDir, configured));
  } catch {
    // Not set (a bare clone), or unreadable.
  }
  for (const candidate of candidates) {
    try {
      const match = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(candidate, ".git"), "utf8"));
      if (match?.[1] && realOrSelf(resolve(candidate, match[1])) === realOrSelf(commonDir)) return candidate;
    } catch {
      // No `.git` file there.
    }
  }
  return commonDir;
}

async function commonDir(cwd: string): Promise<string> {
  return trimmed(await runGit(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
}

/**
 * The common git dir of a linked worktree (the main repository's `.git`, which holds its
 * objects, refs and the worktree's own entry); undefined for a main checkout or outside git.
 */
export async function linkedWorktreeGitDir(cwd: string): Promise<string | undefined> {
  try {
    const [gitDir, common] = trimmed(await runGit(cwd, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"])).split("\n").map((line) => line.trim());
    return gitDir && common && realOrSelf(gitDir) !== realOrSelf(common) ? realOrSelf(common) : undefined;
  } catch {
    return undefined;
  }
}

/** The main repository root (real path); throws a GitError outside a repository. */
export async function repoRoot(cwd: string): Promise<string> {
  return realOrSelf(await repoRootFromCommonDir(await commonDir(cwd)));
}

interface Registered {
  path: string;
  branch: string | null;
  missing: boolean;
}

/** Every worktree git has registered; `missing` when prunable or its folder is gone. */
async function registeredWorktrees(cwd: string): Promise<Registered[]> {
  const out = await runGit(cwd, ["worktree", "list", "--porcelain", "-z"]);
  const worktrees: Registered[] = [];
  let current: { path: string; branch?: string; prunable?: boolean } | null = null;
  let mainIsBare = false;
  const flush = () => {
    if (current?.path) worktrees.push({ path: current.path, branch: current.branch ?? null, missing: current.prunable === true || !existsSync(current.path) });
    current = null;
  };
  for (const line of out.split("\0")) {
    if (line.startsWith("worktree ")) {
      flush();
      current = { path: line.slice("worktree ".length) };
    } else if (line === "bare" && current && worktrees.length === 0) {
      mainIsBare = true;
    } else if (line.startsWith("branch ") && current) {
      current.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
    } else if (line.startsWith("prunable") && current) {
      current.prunable = true;
    } else if (line === "") {
      flush();
    }
  }
  flush();
  // For a submodule git names its git dir as the main worktree, not the checkout.
  const [main] = worktrees;
  if (main && !mainIsBare && !existsSync(join(main.path, ".git"))) {
    const dir = await commonDir(cwd);
    if (main.path === dir) {
      const checkout = await repoRootFromCommonDir(dir);
      if (checkout !== dir) Object.assign(main, { path: checkout, missing: !existsSync(checkout) });
    }
  }
  return worktrees;
}

/** The worktrees that can be opened: prunable or vanished ones are left out. */
export async function listWorktrees(cwd: string): Promise<WorktreeInfo[]> {
  return (await registeredWorktrees(cwd)).filter((w) => !w.missing).map(({ path, branch }, index) => ({ path, branch, isMain: index === 0 }));
}

export function findCurrentWorktreePath(worktrees: readonly WorktreeInfo[], cwd: string): string | null {
  const real = realOrSelf(cwd);
  return worktrees.find((w) => w.path === real)?.path ?? null;
}

function folderName(branch: string): string {
  return branch.replace(/[/\\:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "");
}

/** A branch name git accepts, normalized as git does; never an option. */
async function checkedBranch(cwd: string, branch: string): Promise<string> {
  const name = branch.trim();
  if (!name || name.startsWith("-")) throw new WorktreeError(400, "Invalid branch name");
  try {
    return trimmed(await runGit(cwd, ["check-ref-format", "--branch", name]));
  } catch {
    throw new WorktreeError(400, "Invalid branch name");
  }
}

async function refExists(root: string, ref: string): Promise<boolean> {
  try {
    await runGit(root, ["rev-parse", "--verify", "--quiet", ref]);
    return true;
  } catch {
    return false;
  }
}

/** Creates `<repo>-worktrees/<branch>`, on the branch if it exists, else a new one (from origin's tip when fetched). Never fetches. */
export async function addWorktree(cwd: string, branchName: string): Promise<{ path: string; branch: string }> {
  const branch = await checkedBranch(cwd, branchName);
  const dirName = folderName(branch);
  if (!dirName) throw new WorktreeError(400, "Invalid branch name");
  const root = await repoRoot(cwd);
  // Before the folder check: a branch that has a worktree also has its folder,
  // and the answer is where that checkout is. A missing entry still holds it.
  const holder = (await registeredWorktrees(root)).find((w) => w.branch === branch);
  if (holder) {
    throw new WorktreeError(409, holder.missing ? "The branch belongs to a worktree whose folder is gone" : "The branch is checked out in another worktree", {
      code: holder.missing ? "branch_worktree_missing" : "branch_in_use",
      extra: { branch, worktreePath: holder.path },
    });
  }
  const baseDir = `${resolve(root)}-worktrees`;
  const path = join(baseDir, dirName);
  if (existsSync(path)) throw new WorktreeError(409, "A folder for this branch already exists", { code: "folder_exists" });
  await mkdir(baseDir, { recursive: true });
  // Large repositories take minutes to check out.
  const timeoutMs = 5 * 60_000;
  try {
    if (await refExists(root, `refs/heads/${branch}`)) {
      await runGit(root, ["worktree", "add", "--", path, branch], { filters: true, timeoutMs });
    } else {
      const remote = `refs/remotes/origin/${branch}`;
      await runGit(root, ["worktree", "add", "-b", branch, "--", path, ...((await refExists(root, remote)) ? [remote] : [])], { filters: true, timeoutMs });
    }
  } catch (error) {
    throw new WorktreeError(400, "git could not create the worktree", { detail: error instanceof GitError ? error.stderr : "" });
  }
  return { path, branch };
}

/**
 * Removes a linked worktree. Git refuses a dirty one (or one with initialized
 * submodules) without force: that answers 409 `dirty`, and the page asks.
 */
export async function removeWorktree(cwd: string, worktreePath: string, force: boolean): Promise<void> {
  const target = (await listWorktrees(cwd)).find((w) => w.path === realOrSelf(worktreePath));
  if (!target) throw new WorktreeError(404, "Not a worktree of this repository");
  if (target.isMain) throw new WorktreeError(400, "Cannot remove the main worktree");
  try {
    await runGit(cwd, ["worktree", "remove", ...(force ? ["--force"] : []), "--", target.path], { filters: true, timeoutMs: 5 * 60_000 });
  } catch (error) {
    const stderr = error instanceof GitError ? error.stderr : "";
    if (/contains modified or untracked files|is dirty|containing submodules/i.test(stderr)) {
      throw new WorktreeError(409, "The worktree has changes", { code: "dirty", detail: stderr });
    }
    throw new WorktreeError(400, "git could not remove the worktree", { detail: stderr });
  }
}

/** The folders a session in `cwd` belongs to: `cwd` and, in a linked worktree, its repository's main folder. */
export async function projectFolders(cwd: string): Promise<string[]> {
  const common = await linkedWorktreeGitDir(cwd);
  return common ? [cwd, await repoRootFromCommonDir(common)] : [cwd];
}
