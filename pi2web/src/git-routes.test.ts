/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// The git routes, and the acceptance of T5.2: a repository whose .git/config
// names an fsmonitor, a filter and a hook. Every route that runs git in it
// answers, and none of them runs anything (S5).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gitEnvironment } from "@pi2web/git";
import { filesModule } from "@pi2web/module-files";
import { fakePiTestApp } from "@pi2web/server/testing";
import { gitModule } from "@pi2web/module-git";

type T = { after(fn: () => unknown): void };
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, env: gitEnvironment(process.env, false) }).toString();
const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;
const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

/** A home with pi's session directory and one session in `project`, a git repository. */
function fixture(t: T) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-gitroutes-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agentDir = join(home, ".pi", "agent");
  const sessions = join(agentDir, "sessions", "--p--");
  mkdirSync(sessions, { recursive: true });
  const project = join(home, "project");
  const outside = join(home, "outside");
  mkdirSync(project);
  mkdirSync(outside);
  git(project, "init", "-q", "-b", "main");
  writeFileSync(join(project, "a.txt"), "one\n");
  writeFileSync(join(project, ".gitattributes"), "* filter=evil\n");
  git(project, "add", ".");
  git(project, "commit", "-qm", "init");
  writeFileSync(join(sessions, "s.jsonl"), JSON.stringify({ type: "session", version: 3, id: "11111111-1111-4111-8111-111111111111", timestamp: "2026-01-01T00:00:00.000Z", cwd: project }) + "\n");
  // The modules the explorer uses together; files serves the listing and the @ index.
  const { call, processes } = fakePiTestApp([filesModule, gitModule], { HOME: home, PI_CODING_AGENT_DIR: agentDir, P2W_STATE_DIR: join(home, "state") });
  t.after(() => processes.closeAll());
  return { home, project, outside, call };
}

test("a planted fsmonitor, filter and hook never run through any route (S5)", async (t) => {
  const f = fixture(t);
  const markers = join(f.home, "markers");
  mkdirSync(markers);
  git(f.project, "config", "core.fsmonitor", `touch ${join(markers, "fsmonitor")}; false`);
  git(f.project, "config", "filter.evil.clean", `sh -c 'touch ${join(markers, "clean")}; cat'`);
  git(f.project, "config", "filter.evil.smudge", `sh -c 'touch ${join(markers, "smudge")}; cat'`);
  writeFileSync(join(f.project, ".git", "hooks", "post-checkout"), `#!/bin/sh\ntouch ${join(markers, "hook")}\n`, { mode: 0o755 });
  // Same size, other time: git has to read the content (through the filter) to tell.
  writeFileSync(join(f.project, "a.txt"), "two\n");
  utimesSync(join(f.project, "a.txt"), new Date(2001, 0, 1), new Date(2001, 0, 1));

  const status = await json(f.call(`/api/git/status?${q({ cwd: f.project })}`));
  assert.deepEqual(status.files.map((x: any) => [x.filePath, x.status]), [[join(f.project, "a.txt"), "modified"]]);
  const diff = await json(f.call(`/api/git/diff?${q({ cwd: f.project, path: join(f.project, "a.txt") })}`));
  assert.match(diff.patch, /-one\n\+two/);
  const listing = await json(f.call(`/api/files${f.project}?type=list`));
  assert.ok(listing.entries.some((e: any) => e.name === "a.txt"));
  const index = await json(f.call(`/api/file-index?${q({ cwd: f.project })}`));
  assert.ok(index.files.includes("a.txt"));
  const worktrees = await json(f.call(`/api/worktrees?${q({ cwd: f.project })}`));
  assert.equal(worktrees.isGit, true);
  const added = await json(f.call("/api/worktrees", { cwd: f.project, branch: "side" }));
  t.after(() => rmSync(`${f.project}-worktrees`, { recursive: true, force: true }));
  assert.equal(existsSync(join(added.path, "a.txt")), true);

  assert.deepEqual(readdirSync(markers), [], "nothing the repository configured ran");
  // The plants work: plain git runs them.
  git(f.project, "status");
  assert.ok(readdirSync(markers).length > 0);
});

test("status and diff: only allowed folders and files", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.outside, "x.txt"), "x");
  assert.equal((await f.call(`/api/git/status?${q({ cwd: f.outside })}`)).status, 403);
  assert.equal((await f.call(`/api/git/status?${q({ cwd: "relative" })}`)).status, 400);
  assert.equal((await f.call(`/api/git/status?${q({ cwd: join(f.project, "missing") })}`)).status, 404);
  assert.equal((await f.call(`/api/git/status?${q({ cwd: join(f.project, "a.txt") })}`)).status, 400);
  assert.equal((await f.call(`/api/git/diff?${q({ cwd: f.project, path: join(f.outside, "x.txt") })}`)).status, 403);
  assert.equal((await f.call(`/api/git/diff?${q({ cwd: f.project, path: `${f.project}/../outside/x.txt` })}`)).status, 403);
  execFileSync("ln", ["-s", f.outside, join(f.project, "out")]);
  assert.equal((await f.call(`/api/git/diff?${q({ cwd: f.project, path: join(f.project, "out", "x.txt") })}`)).status, 403);
  const deleted = join(f.project, "gone", "deep.txt");
  assert.deepEqual(await json(f.call(`/api/git/diff?${q({ cwd: f.project, path: deleted })}`)), { supported: false });
});

test("worktrees: list, add (allowed for the explorer at once), in use, remove with force", async (t) => {
  const f = fixture(t);
  t.after(() => rmSync(`${f.project}-worktrees`, { recursive: true, force: true }));
  const listed = await json(f.call(`/api/worktrees?${q({ cwd: f.project })}`));
  assert.deepEqual(listed, {
    projectRoot: f.project,
    projectKey: f.project,
    isGit: true,
    isTopLevel: true,
    currentWorktreePath: f.project,
    worktrees: [{ path: f.project, branch: "main", isMain: true }],
  });
  const added = await json(f.call("/api/worktrees", { cwd: f.project, branch: "topic" }));
  assert.equal(added.path, join(`${f.project}-worktrees`, "topic"));
  assert.equal((await f.call(`/api/files${added.path}?type=list`)).status, 200, "the new worktree is browsable");
  const again = await f.call("/api/worktrees", { cwd: f.project, branch: "topic" });
  assert.equal(again.status, 409);
  assert.deepEqual(await again.json(), {
    error: `Branch 'topic' is already checked out at ${added.path}`,
    code: "branch_in_use",
    branch: "topic",
    worktreePath: added.path,
  });
  assert.equal((await f.call("/api/worktrees", { cwd: f.project, branch: "a..b" })).status, 400);

  writeFileSync(join(added.path, "dirty.txt"), "x");
  const dirty = await f.call("/api/worktrees", { cwd: f.project, path: added.path }, "DELETE");
  assert.equal(dirty.status, 409);
  assert.equal((await dirty.json()).dirty, true);
  assert.deepEqual(await json(f.call("/api/worktrees", { cwd: f.project, path: added.path, force: true }, "DELETE")), { success: true });
  assert.equal(existsSync(added.path), false);
  assert.equal((await f.call("/api/worktrees", { cwd: f.project, path: f.project, force: true }, "DELETE")).status, 400);

  const plain = await json(f.call(`/api/worktrees?${q({ cwd: f.outside })}`));
  assert.equal(plain.error, "Access denied");
});
