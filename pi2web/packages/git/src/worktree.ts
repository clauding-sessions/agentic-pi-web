// Worktrees of a project: list, add, remove. Ported from Pi Web's
// lib/worktree.ts; every git call through `runGit()` (S5: `worktree add`
// runs no post-checkout hook and no filter of the repository).
import { existsSync, readFileSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { runGit } from "./run.ts";

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  isMain: boolean;
}

/** A refusal whose message may go to the client. */
export class WorktreeError extends Error {}

/**
 * A branch git will not check out twice: another worktree has it. `missing`:
 * that worktree's folder is gone, and git keeps the branch until
 * `git worktree prune` clears the entry (never run here).
 */
export class WorktreeBranchInUseError extends WorktreeError {
  readonly branch: string;
  readonly worktreePath: string;
  readonly missing: boolean;
  constructor(branch: string, worktreePath: string, missing: boolean) {
    super(
      missing
        ? `Branch '${branch}' belongs to a worktree whose folder is gone: ${worktreePath}; git worktree prune clears it`
        : `Branch '${branch}' is already checked out at ${worktreePath}`,
    );
    this.branch = branch;
    this.worktreePath = worktreePath;
    this.missing = missing;
  }
}

const realOrSelf = (path: string) => realpath(path).catch(() => path);

async function git(cwd: string, args: string[], timeoutMs = 10_000): Promise<string> {
  const result = await runGit(cwd, args, { timeoutMs, maxBytes: 1024 * 1024 });
  if (result.code !== 0) throw new WorktreeError(gitMessage(result.stderr));
  return result.stdout.trim();
}

/** git's first line, without its `fatal:` prefix: short, and enough to say what went wrong. */
function gitMessage(stderr: string): string {
  const line = stderr.split("\n").map((l) => l.trim()).find(Boolean) ?? "git failed";
  return line.replace(/^(fatal|error):\s*/i, "").slice(0, 300);
}

/**
 * The folder a repository's worktrees group under, from its common git dir: the
 * folder holding `.git`, or a bare repo a `.git` file beside it points at
 * (`project/.bare`). Any other bare clone is its own root. A submodule's git
 * dir names its checkout as `core.worktree`; that counts only when the
 * checkout's `.git` file points back.
 */
async function repoRootFromCommonDir(commonDir: string): Promise<string> {
  const parent = dirname(commonDir);
  if (basename(commonDir) === ".git") return parent;
  const candidates = [parent];
  // Reading a config file by name runs nothing.
  const configured = await runGit(commonDir, ["config", "--file", join(commonDir, "config"), "--get", "core.worktree"], { readOnly: true });
  if (configured.code === 0 && configured.stdout.trim()) candidates.unshift(resolve(commonDir, configured.stdout.trim()));
  for (const candidate of candidates) {
    try {
      const match = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(candidate, ".git"), "utf8"));
      if (match?.[1] && (await realOrSelf(resolve(candidate, match[1]))) === (await realOrSelf(commonDir))) return candidate;
    } catch {
      // No `.git` file there.
    }
  }
  return commonDir;
}

async function commonDirOf(cwd: string): Promise<string> {
  return git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
}

/** The main repository's folder; throws outside git. */
export async function repoRoot(cwd: string): Promise<string> {
  return realOrSelf(await repoRootFromCommonDir(await commonDirOf(cwd)));
}

/** Every worktree git has registered; `missing` when prunable or its folder is gone. */
async function registeredWorktrees(cwd: string): Promise<{ path: string; branch: string | null; missing: boolean }[]> {
  const out = await git(cwd, ["worktree", "list", "--porcelain"]);
  const worktrees: { path: string; branch: string | null; missing: boolean }[] = [];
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
  // For a submodule git lists its git dir as the main worktree, not the checkout.
  const main = worktrees[0];
  if (main && !mainIsBare && !existsSync(join(main.path, ".git"))) {
    const commonDir = await commonDirOf(cwd);
    if (main.path === commonDir) {
      const checkout = await repoRootFromCommonDir(commonDir);
      if (checkout !== commonDir) Object.assign(main, { path: checkout, missing: !existsSync(checkout) });
    }
  }
  return worktrees;
}

/** The worktrees that can be browsed (prunable and vanished ones left out), the main one first. */
export async function listWorktrees(cwd: string): Promise<WorktreeInfo[]> {
  return (await registeredWorktrees(cwd)).filter((w) => !w.missing).map(({ path, branch }, index) => ({ path, branch, isMain: index === 0 }));
}

export async function currentWorktreePath(worktrees: readonly WorktreeInfo[], cwd: string): Promise<string | null> {
  const real = await realOrSelf(cwd);
  return worktrees.find((w) => w.path === real)?.path ?? null;
}

const dirNameFor = (branch: string) => branch.replace(/[/\\:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * Adds a worktree for `branch` in `<repo>-worktrees/<branch>`: the branch if
 * it exists, else a new one from the fetched remote tip or HEAD. Offline: no fetch.
 */
export async function addWorktree(cwd: string, branch: string): Promise<{ path: string; branch: string }> {
  const name = branch.trim();
  const dirName = dirNameFor(name);
  if (!name || !dirName) throw new WorktreeError("Branch name is required");
  // git's own rule for branch names; also keeps a name from reading as an option.
  if ((await runGit(cwd, ["check-ref-format", "--branch", name], { readOnly: true })).code !== 0 || name.startsWith("-")) {
    throw new WorktreeError(`Invalid branch name: ${name}`);
  }
  const root = await repoRoot(cwd);
  // Before the folder check: a branch that already has a worktree answers where it is.
  const holder = (await registeredWorktrees(root)).find((w) => w.branch === name);
  if (holder) throw new WorktreeBranchInUseError(name, holder.path, holder.missing);
  const base = `${resolve(root)}-worktrees`;
  const path = join(base, dirName);
  if (existsSync(path)) throw new WorktreeError(`Directory already exists: ${path}`);
  await mkdir(base, { recursive: true });

  const exists = async (ref: string) => (await runGit(root, ["rev-parse", "--verify", "--quiet", ref], { readOnly: true })).code === 0;
  // Large repositories take minutes to check out.
  const timeout = 5 * 60_000;
  if (await exists(`refs/heads/${name}`)) {
    await git(root, ["worktree", "add", "--", path, name], timeout);
  } else {
    const remote = `refs/remotes/origin/${name}`;
    await git(root, ["worktree", "add", "-b", name, "--", path, ...((await exists(remote)) ? [remote] : [])], timeout);
  }
  return { path, branch: name };
}

/** Removes a linked worktree of `cwd`'s repository (never the main one). */
export async function removeWorktree(cwd: string, worktreePath: string, force: boolean): Promise<void> {
  const real = await realOrSelf(worktreePath);
  const target = (await listWorktrees(cwd)).find((w) => w.path === real);
  if (!target) throw new WorktreeError("Not a worktree of this repository");
  if (target.isMain) throw new WorktreeError("Cannot remove the main worktree");
  await git(cwd, ["worktree", "remove", ...(force ? ["--force"] : []), "--", target.path]);
}

/**
 * Git refuses to remove a dirty worktree, or one with initialized submodules,
 * without --force (messages in the C locale). A locked one needs a double
 * force and is left out: a single force would only fail.
 */
export function removalRequiresForce(message: string): boolean {
  return /contains modified or untracked files|is dirty|containing submodules/i.test(message);
}
