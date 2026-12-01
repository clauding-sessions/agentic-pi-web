/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// /api/worktrees and /api/git/status on the fake pi: the listing and its
// grants, creating with the refusal codes the form translates, removing a
// dirty worktree only with force, and folders outside the allow-list refused.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { processGrants } from "@pi2web/files";
import { fakePiTestApp } from "@pi2web/server/testing";
import { gitModule } from "./index.ts";

const base = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "p2w-worktree-routes-")));
fs.writeFileSync(path.join(base, "gitconfig"), "");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_CONFIG_GLOBAL = path.join(base, "gitconfig");
process.env.GIT_CEILING_DIRECTORIES = base;
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8", stdio: "pipe" });
const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;

test("worktrees: listed and granted, created with git's refusals as codes, removed only with force when dirty", async (t) => {
  const repo = path.join(base, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "seed");
  // The repository is a session's folder.
  const sessions = path.join(base, "agent", "sessions", "--repo--");
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, "s.jsonl"), JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: "2026-01-01T00:00:00.000Z", cwd: repo }) + "\n");
  const { call, processes } = fakePiTestApp([gitModule], { PI_CODING_AGENT_DIR: path.join(base, "agent"), P2W_STATE_DIR: path.join(base, "state") });
  t.after(() => processes.closeAll());
  const list = () => json(call(`/api/worktrees?cwd=${encodeURIComponent(repo)}`));

  const first = await list();
  assert.deepEqual(first, { projectRoot: repo, projectKey: repo, isGit: true, isTopLevel: true, currentWorktreePath: repo, worktrees: [{ path: repo, branch: "main", isMain: true }] });

  const created = await call("/api/worktrees", { cwd: repo, branch: "feature/x" });
  assert.equal(created.status, 200);
  const worktree = path.join(`${repo}-worktrees`, "feature-x");
  assert.deepEqual(await created.json(), { path: worktree, branch: "feature/x" });
  assert.ok(processGrants.list().includes(worktree), "a new worktree is browsable at once");
  assert.equal((await list()).worktrees.length, 2);

  const again = await call("/api/worktrees", { cwd: repo, branch: "feature/x" });
  assert.equal(again.status, 409);
  assert.deepEqual({ ...((await again.json()) as object), error: "…" }, { error: "…", code: "branch_in_use", branch: "feature/x", worktreePath: worktree });
  assert.equal((await call("/api/worktrees", { cwd: repo, branch: "-x" })).status, 400);
  assert.equal((await call("/api/worktrees", { cwd: repo, branch: "a..b" })).status, 400);

  fs.writeFileSync(path.join(worktree, "a.txt"), "dirty\n");
  const dirty = await call("/api/worktrees", { cwd: repo, path: worktree }, "DELETE");
  assert.equal(dirty.status, 409);
  assert.equal(((await dirty.json()) as { dirty: boolean }).dirty, true);
  assert.equal((await call("/api/worktrees", { cwd: repo, path: repo }, "DELETE")).status, 400, "never the main checkout");
  assert.deepEqual(await json(call("/api/worktrees", { cwd: repo, path: worktree, force: true }, "DELETE")), { success: true });
  assert.equal(fs.existsSync(worktree), false);

  const status = await json(call(`/api/git/status?cwd=${encodeURIComponent(repo)}`));
  assert.equal(status.isGitRepository, true);
  for (const res of [
    call(`/api/worktrees?cwd=${encodeURIComponent(base)}`),
    call(`/api/git/status?cwd=${encodeURIComponent(base)}`),
    call("/api/worktrees", { cwd: base, branch: "y" }),
  ]) assert.equal((await res).status, 403);
  assert.equal((await call("/api/git/status?cwd=relative")).status, 400);
});
