// Worktrees on real repositories. Ported from Pi Web's lib/worktree.test.mjs
// (project grouping without git is packages/session-files' project.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WorktreeBranchInUseError, addWorktree, currentWorktreePath, listWorktrees, removalRequiresForce, removeWorktree, repoRoot } from "./index.ts";
import { gitEnvironment } from "./run.ts";

type T = { after(fn: () => void): void };
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, env: gitEnvironment(process.env, false) }).toString();

function repo(t: T): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "p2w-wt-")));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(`${dir}-worktrees`, { recursive: true, force: true });
  });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

test("a new worktree for a new branch, listed after the main one, browsable from either", async (t) => {
  const dir = repo(t);
  const added = await addWorktree(dir, "feature/x");
  assert.deepEqual(added, { path: join(`${dir}-worktrees`, "feature-x"), branch: "feature/x" });
  assert.equal(existsSync(join(added.path, "a.txt")), true);
  const listed = await listWorktrees(added.path);
  assert.deepEqual(listed, [
    { path: dir, branch: "main", isMain: true },
    { path: added.path, branch: "feature/x", isMain: false },
  ]);
  assert.equal(await currentWorktreePath(listed, added.path), added.path);
  assert.equal(await repoRoot(added.path), dir, "a worktree's repository is the main checkout");
});

test("an existing branch is checked out; one another worktree holds is named with that worktree", async (t) => {
  const dir = repo(t);
  git(dir, "branch", "old");
  const added = await addWorktree(dir, "old");
  assert.equal(git(added.path, "branch", "--show-current").trim(), "old");
  await assert.rejects(addWorktree(dir, "old"), (error) => error instanceof WorktreeBranchInUseError && error.worktreePath === added.path && !error.missing);
  rmSync(added.path, { recursive: true });
  await assert.rejects(addWorktree(dir, "old"), (error) => error instanceof WorktreeBranchInUseError && error.missing);
});

test("branch names git refuses, or that read as an option, are refused", async (t) => {
  const dir = repo(t);
  for (const name of ["-x", "a..b", "bad~name", "  "]) await assert.rejects(addWorktree(dir, name), name);
});

test("removing: a dirty worktree needs force, the main one never goes, a path through a link works", async (t) => {
  const dir = repo(t);
  const added = await addWorktree(dir, "topic");
  writeFileSync(join(added.path, "dirty.txt"), "x");
  const refusal = await removeWorktree(dir, added.path, false).then(() => "", (error: Error) => error.message);
  assert.equal(removalRequiresForce(refusal), true, refusal);
  const link = `${dir}-wtlink`;
  symlinkSync(added.path, link);
  t.after(() => rmSync(link, { force: true }));
  await removeWorktree(dir, link, true);
  assert.equal(existsSync(added.path), false);
  await assert.rejects(removeWorktree(dir, dir, true), /main worktree/);
  await assert.rejects(removeWorktree(dir, "/elsewhere", true), /Not a worktree/);
});

test("worktree add runs no post-checkout hook of the repository", async (t) => {
  const dir = repo(t);
  const marker = join(dir, "HOOK");
  writeFileSync(join(dir, ".git", "hooks", "post-checkout"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  await addWorktree(dir, "hooked");
  assert.equal(existsSync(marker), false);
});

test("outside a repository listing throws (the route answers isGit: false)", async (t) => {
  const plain = realpathSync(mkdtempSync(join(tmpdir(), "p2w-nowt-")));
  t.after(() => rmSync(plain, { recursive: true, force: true }));
  await assert.rejects(listWorktrees(plain));
});
