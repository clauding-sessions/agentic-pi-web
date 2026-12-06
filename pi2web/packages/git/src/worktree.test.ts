// Worktree operations, taken over from Pi Web's lib/worktree.test.mjs. The
// project grouping half (resolveProject) lives in packages/session-files.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addWorktree, findCurrentWorktreePath, linkedWorktreeGitDir, listWorktrees, removeWorktree, WorktreeError } from "./worktree.ts";

type T = { after(fn: () => unknown): void };
const IDENTITY = ["-c", "user.name=P2W Test", "-c", "user.email=p2w@example.invalid", "-c", "commit.gpgsign=false"];
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...IDENTITY, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

function linkedWorktree(t: T) {
  const tempRoot = realpathSync(mkdtempSync(join(tmpdir(), "p2w-worktree-")));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));
  const repo = join(tempRoot, "repo");
  const linked = join(tempRoot, "linked");
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "README.md"), "# test\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-qm", "initial");
  git(repo, "worktree", "add", "-q", "-b", "feature/phantom", linked);
  return { tempRoot, repo, linked };
}

const refusal = (code: string, worktreePath?: string) => (error: unknown) => {
  assert.ok(error instanceof WorktreeError, String(error));
  assert.equal(error.code, code);
  if (worktreePath) assert.equal(error.extra.worktreePath, worktreePath);
  return true;
};

test("lists the main and linked worktrees and finds the current one, by its real path", async (t) => {
  const { tempRoot, repo, linked } = linkedWorktree(t);
  const worktrees = await listWorktrees(linked);
  assert.deepEqual(worktrees, [
    { path: repo, branch: git(repo, "symbolic-ref", "--short", "HEAD"), isMain: true },
    { path: linked, branch: "feature/phantom", isMain: false },
  ]);
  symlinkSync(tempRoot, join(tempRoot, "..", `${tempRoot.split("/").pop()}-alias`));
  t.after(() => rmSync(`${tempRoot}-alias`, { force: true }));
  assert.equal(findCurrentWorktreePath(worktrees, `${tempRoot}-alias/linked`), linked);
  await assert.rejects(listWorktrees(tempRoot));
});

test("a linked worktree names the main repository's .git; a main checkout and a plain folder none", async (t) => {
  const { tempRoot, repo, linked } = linkedWorktree(t);
  assert.equal(await linkedWorktreeGitDir(linked), join(repo, ".git"));
  mkdirSync(join(linked, "sub"));
  assert.equal(await linkedWorktreeGitDir(join(linked, "sub")), join(repo, ".git"));
  assert.equal(await linkedWorktreeGitDir(repo), undefined);
  assert.equal(await linkedWorktreeGitDir(tempRoot), undefined);
});

test("New worktree checks out an existing branch or origin's, and names the checkout that has it (#1431)", async (t) => {
  const { tempRoot, repo, linked } = linkedWorktree(t);
  const origin = join(tempRoot, "origin");
  const clone = join(tempRoot, "clone");
  git(tempRoot, "clone", "-q", "--bare", repo, origin);
  git(origin, "branch", "remote-only");
  git(tempRoot, "clone", "-q", origin, clone);
  git(clone, "branch", "free");

  const free = await addWorktree(clone, "free");
  assert.deepEqual(free, { path: join(`${clone}-worktrees`, "free"), branch: "free" });
  assert.equal(git(free.path, "symbolic-ref", "HEAD"), "refs/heads/free");
  const remote = await addWorktree(clone, "remote-only");
  assert.equal(git(remote.path, "rev-parse", "--abbrev-ref", "@{upstream}"), "origin/remote-only");
  const fresh = await addWorktree(clone, "feature/new_thing");
  assert.equal(fresh.path, join(`${clone}-worktrees`, "feature-new_thing"));

  await assert.rejects(addWorktree(repo, "feature/phantom"), refusal("branch_in_use", linked));
  await assert.rejects(addWorktree(clone, git(clone, "symbolic-ref", "--short", "HEAD")), refusal("branch_in_use", clone));
  await assert.rejects(addWorktree(clone, "free"), refusal("branch_in_use", free.path));
  rmSync(linked, { recursive: true, force: true });
  await assert.rejects(addWorktree(repo, "feature/phantom"), refusal("branch_worktree_missing", linked));
  // Nothing was pruned: the entry is the user's to clear.
  assert.match(git(repo, "worktree", "list", "--porcelain"), /prunable/);
});

test("a branch name git refuses, or one that reads as an option, creates nothing", async (t) => {
  const { tempRoot, repo } = linkedWorktree(t);
  for (const name of ["-b", "--force", "a..b", "x~1", "has space?", "ends.lock", " "]) {
    await assert.rejects(addWorktree(repo, name), (e: unknown) => e instanceof WorktreeError && e.status === 400, name);
  }
  assert.equal(existsSync(join(tempRoot, "repo-worktrees")), false);
});

test("a folder in the way is a refusal, not git's", async (t) => {
  const { repo } = linkedWorktree(t);
  mkdirSync(join(`${repo}-worktrees`, "taken"), { recursive: true });
  await assert.rejects(addWorktree(repo, "taken"), refusal("folder_exists"));
});

test("removing a dirty worktree asks for force; force, and a path through a link, remove it", async (t) => {
  const { tempRoot, repo, linked } = linkedWorktree(t);
  writeFileSync(join(linked, "untracked.txt"), "discard me\n");
  await assert.rejects(removeWorktree(repo, linked, false), refusal("dirty"));
  assert.ok(existsSync(linked));
  symlinkSync(tempRoot, join(tempRoot, "alias"));
  await removeWorktree(repo, join(tempRoot, "alias", "linked"), true);
  assert.equal(existsSync(linked), false);
  await assert.rejects(removeWorktree(repo, repo, true), (e: unknown) => e instanceof WorktreeError && e.status === 400, "never the main worktree");
  await assert.rejects(removeWorktree(repo, tempRoot, true), (e: unknown) => e instanceof WorktreeError && e.status === 404);
});

test("worktrees of bare clones go beside their clone, not into the folder holding them (#1049)", async (t) => {
  const { tempRoot, repo } = linkedWorktree(t);
  const parent = join(tempRoot, "parent");
  const clone = join(parent, "repo1.git");
  git(tempRoot, "clone", "-q", "--bare", repo, clone);
  git(clone, "worktree", "add", "-q", "-b", "worktree1", join(clone, "worktree1"));
  const created = await addWorktree(join(clone, "worktree1"), "created");
  assert.equal(created.path, join(parent, "repo1.git-worktrees", "created"));
  // The `.bare` layout: project/.git is a file pointing at project/.bare.
  const project = join(tempRoot, "project");
  git(tempRoot, "clone", "-q", "--bare", repo, join(project, ".bare"));
  writeFileSync(join(project, ".git"), "gitdir: ./.bare\n");
  assert.equal((await addWorktree(project, "beside")).path, join(`${project}-worktrees`, "beside"));
});

test("worktrees of a submodule group under its checkout; a core.worktree alone moves nothing", async (t) => {
  const { tempRoot, repo } = linkedWorktree(t);
  const parent = join(tempRoot, "parent");
  execFileSync("git", ["init", "-q", parent]);
  git(parent, "-c", "protocol.file.allow=always", "submodule", "-q", "add", repo, "sm");
  const checkout = join(parent, "sm");
  const linked = join(tempRoot, "sm-linked");
  git(checkout, "worktree", "add", "-q", "-b", "feature", linked);
  assert.equal((await listWorktrees(linked)).find((w) => w.isMain)?.path, checkout);
  assert.equal((await addWorktree(linked, "created")).path, join(`${checkout}-worktrees`, "created"));

  const other = join(tempRoot, "other");
  mkdirSync(other);
  const bare = join(tempRoot, "clones", "repo.git");
  git(tempRoot, "clone", "-q", "--bare", repo, bare);
  git(bare, "config", "core.worktree", other);
  git(bare, "worktree", "add", "-q", "-b", "wt", join(tempRoot, "clones", "wt"));
  assert.equal((await addWorktree(join(tempRoot, "clones", "wt"), "x")).path, join(`${bare}-worktrees`, "x"));
});
