import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inferRemovedWorktree, projectIdentityKey, resolveProject } from "./project.ts";

test("a project from git's files: the checkout, its branch, a worktree under its repository", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p2w-project-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(join(repo, ".git", "worktrees", "feature"), { recursive: true });
  mkdirSync(join(repo, "sub"));
  writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
  const tree = join(root, "repo-worktrees", "feature");
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(tree, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "feature")}\n`);
  writeFileSync(join(repo, ".git", "worktrees", "feature", "HEAD"), "ref: refs/heads/feature/x\n");
  writeFileSync(join(repo, ".git", "worktrees", "feature", "commondir"), "../..\n");
  const plain = join(root, "plain");
  mkdirSync(plain);

  assert.deepEqual(await resolveProject(repo), { projectRoot: repo, branch: "main", isWorktree: false, isTopLevel: true });
  assert.deepEqual(await resolveProject(tree), { projectRoot: repo, branch: "feature/x", isWorktree: true, isTopLevel: true });
  // A subfolder keeps its own identity, as Pi Web grouped it.
  assert.deepEqual(await resolveProject(join(repo, "sub")), { projectRoot: join(repo, "sub"), branch: "main", isWorktree: false, isTopLevel: false });
  assert.equal((await resolveProject(plain)).projectRoot, plain);
  assert.equal((await resolveProject(plain)).branch, null);
  writeFileSync(join(repo, ".git", "HEAD"), "0123456789abcdef\n");
  assert.equal((await resolveProject(join(repo, "sub"))).branch, "main", "cached for a moment");
});

test("a removed worktree groups back under a repository that is still one", (t) => {
  const root = mkdtempSync(join(tmpdir(), "p2w-removed-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "repo", ".git"), { recursive: true });
  assert.deepEqual(inferRemovedWorktree(join(root, "repo-worktrees", "gone")), { projectRoot: join(root, "repo"), branch: "gone", isWorktree: true, isTopLevel: true });
  assert.equal(inferRemovedWorktree(join(root, "elsewhere", "gone")), null);
  assert.equal(projectIdentityKey("/a/b/"), "/a/b");
});

// From Pi Web's lib/project-identity.test.mjs (the POSIX case; Pi2Web runs on Linux and macOS).
test("project identity keeps case and a backslash, drops a trailing slash", () => {
  assert.notEqual(projectIdentityKey("/Users/Alex/Project"), projectIdentityKey("/users/alex/project"));
  assert.notEqual(projectIdentityKey("/a\\b"), projectIdentityKey("/a/b"));
  assert.equal(projectIdentityKey("/a/b/"), projectIdentityKey("/a/b"));
});
