// Worktrees of a project: list, add, remove (from Pi Web's lib/worktree.ts).
// They take any folder inside the repository and find the main repository
// themselves. New worktrees go to `<repoRoot>-worktrees/<branch>`, the place
// the session list groups back under the repository once one is removed.
// Checkout and removal read work tree files, so filters are emptied, and the
// hooks they would run (post-checkout) are off with every call (S5).
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { runGit, type GitResult } from "./run.ts";

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  isMain: boolean;
}

/** A refusal whose message may go to the browser. */
export class WorktreeError extends Error {
  readonly status: 400 | 409;
  constructor(message: string, status: 400 | 409 = 400) {
    super(message);
    this.name = new.target.name;
    this.status = status;
  }
}

/** A branch git will not check out twice. `missing`: that worktree's folder is gone, and `git worktree prune` clears it. */
export class WorktreeBranchInUseError extends WorktreeError {
  readonly branch: string;
  readonly worktreePath: string;
  readonly missing: boolean;
  constructor(branch: string, worktreePath: string, missing: boolean) {
    super(
      missing
        ? `Branch '${branch}' belongs to a worktree whose folder is gone: ${worktreePath}; git worktree prune clears it`
        : `Branch '${branch}' is already checked out at ${worktreePath}`,
      409,
    );
    this.branch = branch;
    this.worktreePath = worktreePath;
    this.missing = missing;
  }
}

/** A removal git refuses without --force (modified or untracked files, initialized submodules). */
export class WorktreeDirtyError extends WorktreeError {
  constructor(message: string) {
    super(message, 409);
  }
}

const WORKTREE_TIMEOUT_MS = 5 * 60_000;

function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

const samePath = (a: string, b: string) => resolve(a) === resolve(b);

/** git's own short reason (first line, without `fatal:`), for the browser; never our paths or stack. */
function gitReason(result: GitResult & { ok: false }, fallback: string): string {
  const line = result.stderr.split("\n").find((l) => l.trim())?.replace(/^(fatal|error):\s*/, "").trim();
  return line ? line.slice(0, 300) : fallback;
}

async function git(cwd: string, args: string[], fallback: string, timeoutMs?: number): Promise<string> {
  const result = await runGit(cwd, args, { neutralizeFilters: true, maxBuffer: 1024 * 1024, ...(timeoutMs ? { timeoutMs } : {}) });
  if (!result.ok) throw new WorktreeError(gitReason(result, fallback));
  return result.stdout.trim();
}

/**
 * The folder a repository's worktrees group under, from its common git dir:
 * the folder holding `.git`, or a bare repository a `.git` file there points
 * at. Any other bare clone is its own root (its parent may hold other clones).
 * A submodule's git dir names its checkout as `core.worktree`; that counts
 * only when the checkout's `.git` file points back.
 */
async function repoRootFromCommonDir(commonDir: string): Promise<string> {
  const parent = dirname(commonDir);
  if (basename(commonDir) === ".git") return parent;
  const candidates = [parent];
  const configured = await runGit(commonDir, ["config", "--file", join(commonDir, "config"), "--get", "core.worktree"]);
  if (configured.ok && configured.stdout.trim()) candidates.unshift(resolve(commonDir, configured.stdout.trim()));
  for (const candidate of candidates) {
    try {
      const match = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(candidate, ".git"), "utf8"));
      if (match?.[1] && samePath(realOrSelf(resolve(candidate, match[1])), realOrSelf(commonDir))) return candidate;
    } catch {
      // No `.git` file there.
    }
  }
  return commonDir;
}

async function commonDirOf(cwd: string): Promise<string> {
  return git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], "Not a git repository");
}

/** The main repository's folder; throws outside git. */
export async function getRepoRoot(cwd: string): Promise<string> {
  return realOrSelf(await repoRootFromCommonDir(await commonDirOf(cwd)));
}

interface RegisteredWorktree {
  path: string;
  branch: string | null;
  missing: boolean;
}

/** Every worktree git has registered; `missing` when it is prunable or its folder is gone. */
async function listRegisteredWorktrees(cwd: string): Promise<RegisteredWorktree[]> {
  const out = await git(cwd, ["worktree", "list", "--porcelain"], "Not a git repository");
  const worktrees: RegisteredWorktree[] = [];
  let current: { path: string; branch?: string; prunable?: boolean } | null = null;
  let mainIsBare = false;
  const flush = () => {
    if (current?.path) worktrees.push({ path: current.path, branch: current.branch ?? null, missing: current.prunable === true || !existsSync(current.path) });
    current = null;
  };
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) {
      flush();
      current = { path: line.slice("worktree ".length).trim() };
    } else if (line.trim() === "bare" && current && worktrees.length === 0) {
      mainIsBare = true;
    } else if (line.startsWith("branch ") && current) {
      current.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
    } else if (line.startsWith("prunable") && current) {
      current.prunable = true;
    } else if (line.trim() === "") {
      flush();
    }
  }
  flush();
  // For a submodule git names its git dir as the main worktree, not the checkout.
  const [main] = worktrees;
  if (main && !mainIsBare && !existsSync(join(main.path, ".git"))) {
    const commonDir = await commonDirOf(cwd);
    if (samePath(main.path, commonDir)) {
      const checkout = await repoRootFromCommonDir(commonDir);
      if (!samePath(checkout, commonDir)) Object.assign(main, { path: checkout, missing: !existsSync(checkout) });
    }
  }
  return worktrees;
}

/** The worktrees whose folders exist; the first is the main checkout. Throws outside git. */
export async function listWorktrees(cwd: string): Promise<WorktreeInfo[]> {
  return (await listRegisteredWorktrees(cwd)).filter((w) => !w.missing).map(({ path, branch }, index) => ({ path, branch, isMain: index === 0 }));
}

export function findCurrentWorktreePath(worktrees: readonly WorktreeInfo[], cwd: string): string | null {
  const real = realOrSelf(cwd);
  return worktrees.find((w) => samePath(w.path, real))?.path ?? null;
}

const sanitizeBranchForDir = (branch: string) => branch.replace(/[/\\:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "");

/** A branch name git accepts and that is never an option. */
async function checkBranchName(cwd: string, branch: string): Promise<void> {
  if (branch.startsWith("-")) throw new WorktreeError(`Invalid branch name: ${branch}`);
  const result = await runGit(cwd, ["check-ref-format", "--branch", branch]);
  if (!result.ok) throw new WorktreeError(`Invalid branch name: ${branch}`);
}

/** Adds a worktree for `branch` (reused, or created from its fetched remote tip, else HEAD). Offline: never fetches. */
export async function addWorktree(cwd: string, branch: string): Promise<{ path: string; branch: string }> {
  const trimmed = branch.trim();
  if (!trimmed) throw new WorktreeError("Branch name is required");
  const dirName = sanitizeBranchForDir(trimmed);
  if (!dirName) throw new WorktreeError(`Invalid branch name: ${branch}`);
  const repoRoot = await getRepoRoot(cwd);
  await checkBranchName(repoRoot, trimmed);
  // Before the folder check: a missing entry still holds the branch.
  const holder = (await listRegisteredWorktrees(repoRoot)).find((w) => w.branch === trimmed);
  if (holder) throw new WorktreeBranchInUseError(trimmed, holder.path, holder.missing);
  const baseDir = `${resolve(repoRoot)}-worktrees`;
  const worktreePath = join(baseDir, dirName);
  if (existsSync(worktreePath)) throw new WorktreeError(`Directory already exists: ${worktreePath}`);
  mkdirSync(baseDir, { recursive: true });

  const exists = (ref: string) => runGit(repoRoot, ["rev-parse", "--verify", "--quiet", ref]).then((r) => r.ok);
  if (await exists(`refs/heads/${trimmed}`)) {
    await git(repoRoot, ["worktree", "add", "--", worktreePath, trimmed], "Could not add the worktree", WORKTREE_TIMEOUT_MS);
  } else {
    const remote = `refs/remotes/origin/${trimmed}`;
    const startFrom = (await exists(remote)) ? [remote] : [];
    await git(repoRoot, ["worktree", "add", "-b", trimmed, "--", worktreePath, ...startFrom], "Could not add the worktree", WORKTREE_TIMEOUT_MS);
  }
  return { path: worktreePath, branch: trimmed };
}

/** Git refuses these without --force; a locked worktree (double force) is deliberately not matched. */
export function worktreeRemovalRequiresForce(message: string): boolean {
  return /contains modified or untracked files|is dirty|containing submodules/i.test(message);
}

export async function removeWorktree(cwd: string, worktreePath: string, force = false): Promise<void> {
  const target = (await listWorktrees(cwd)).find((w) => samePath(w.path, realOrSelf(worktreePath)));
  if (!target) throw new WorktreeError("Not a worktree of this repository");
  if (target.isMain) throw new WorktreeError("Cannot remove the main worktree");
  // Messages are matched with LC_ALL=C (gitEnvironment), the only way git says why.
  const result = await runGit(cwd, ["worktree", "remove", ...(force ? ["--force"] : []), "--", target.path], { neutralizeFilters: true });
  if (result.ok) return;
  const reason = gitReason(result, "Could not remove the worktree");
  throw worktreeRemovalRequiresForce(result.stderr) ? new WorktreeDirtyError(reason) : new WorktreeError(reason);
}
