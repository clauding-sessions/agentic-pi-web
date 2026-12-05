/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { fakePiTestApp } from "@pi2web/server/testing";
import { gitModule } from "../index.ts";

type T = { after(fn: () => unknown): void };
const IDENTITY = ["-c", "user.name=P2W Test", "-c", "user.email=p2w@example.invalid", "-c", "commit.gpgsign=false"];

async function gitApp(t: T) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-git-routes-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = join(base, "repo");
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "a.txt"), "one\n");
  execFileSync("git", ["-C", repo, ...IDENTITY, "add", "."]);
  execFileSync("git", ["-C", repo, ...IDENTITY, "commit", "-qm", "seed"]);
  const stateDir = join(base, "state");
  await ChosenFolders.at(stateDir).add(repo);
  const { call, processes } = fakePiTestApp([gitModule], { P2W_STATE_DIR: stateDir, PI_CODING_AGENT_DIR: join(base, "agent"), HOME: base });
  t.after(() => processes.closeAll());
  return { base, repo, stateDir, call };
}

const json = async (res: Response | Promise<Response>) => {
  const r = await res;
  return { status: r.status, body: (await r.json()) as any };
};

test("status lists the folder's changes with +N −M; outside the scope or relative is refused", async (t) => {
  const { base, repo, call } = await gitApp(t);
  writeFileSync(join(repo, "a.txt"), "two\n");
  writeFileSync(join(repo, "b.txt"), "b\nc\n");
  const { status, body } = await json(call(`/api/git/status?cwd=${encodeURIComponent(repo)}`));
  assert.equal(status, 200);
  assert.equal(body.isGitRepository, true);
  assert.deepEqual(body.files.map((f: any) => [f.filePath, f.code]), [[join(repo, "a.txt"), "M"], [join(repo, "b.txt"), "U"]]);
  assert.equal(body.additions, 3);
  assert.equal(body.deletions, 1);
  mkdirSync(join(base, "other"));
  assert.equal((await call(`/api/git/status?cwd=${encodeURIComponent(join(base, "other"))}`)).status, 403);
  assert.equal((await call("/api/git/status?cwd=repo")).status, 400);
  assert.equal((await call(`/api/git/status?cwd=${encodeURIComponent(`${repo}/../repo`)}`)).status, 403);
});

test("worktrees: the listing, New worktree (browsable at once), refusals in the page's shape, removal", async (t) => {
  const { repo, stateDir, call } = await gitApp(t);
  const listing = await json(call(`/api/worktrees?cwd=${encodeURIComponent(repo)}`));
  assert.equal(listing.status, 200);
  assert.equal(listing.body.isGit, true);
  assert.equal(listing.body.isTopLevel, true);
  assert.equal(listing.body.projectRoot, repo);
  assert.equal(listing.body.currentWorktreePath, repo);
  assert.equal(listing.body.worktrees.length, 1);

  const created = await json(call("/api/worktrees", { cwd: repo, branch: "feature/x" }));
  assert.deepEqual(created, { status: 200, body: { path: join(`${repo}-worktrees`, "feature-x"), branch: "feature/x" } });
  assert.match(readFileSync(join(stateDir, "file-roots.json"), "utf8"), /feature-x/);
  assert.equal((await call(`/api/git/status?cwd=${encodeURIComponent(created.body.path)}`)).status, 200, "the new worktree is in the scope");

  const again = await json(call("/api/worktrees", { cwd: repo, branch: "feature/x" }));
  assert.deepEqual(again, { status: 409, body: { error: "The branch is checked out in another worktree", code: "branch_in_use", branch: "feature/x", worktreePath: created.body.path } });
  const invalid = await json(call("/api/worktrees", { cwd: repo, branch: "--force" }));
  assert.deepEqual(invalid, { status: 400, body: { error: "Invalid branch name" } });

  writeFileSync(join(created.body.path, "dirt.txt"), "x");
  const dirty = await json(call("/api/worktrees", { cwd: repo, path: created.body.path }, "DELETE"));
  assert.deepEqual(dirty, { status: 409, body: { error: "The worktree has changes", code: "dirty", dirty: true } });
  assert.deepEqual(await json(call("/api/worktrees", { cwd: repo, path: created.body.path, force: true }, "DELETE")), { status: 200, body: { success: true } });
  assert.equal(existsSync(created.body.path), false);
});

test("a folder outside git lists no worktrees; one outside the scope is refused", async (t) => {
  const { base, stateDir, call } = await gitApp(t);
  const plain = join(base, "plain");
  mkdirSync(plain);
  assert.equal((await call(`/api/worktrees?cwd=${encodeURIComponent(plain)}`)).status, 403);
  await ChosenFolders.at(stateDir).add(plain);
  const listing = await json(call(`/api/worktrees?cwd=${encodeURIComponent(plain)}`));
  assert.equal(listing.body.isGit, false);
  assert.deepEqual(listing.body.worktrees, []);
  assert.equal((await call("/api/worktrees", { cwd: join(base, "nope"), branch: "x" })).status, 403);
});
