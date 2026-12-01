// The changes view and a file's diff on real repositories. Ported from Pi
// Web's lib/git-changes.test.mjs, lib/git-literal-paths.test.mjs and
// app/api/git/diff/route.test.mjs (the route's checks are in modules/git).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classifyStatus, gitFileDiff, gitStatus, parsePorcelainV1 } from "./index.ts";
import { gitEnvironment } from "./run.ts";

type T = { after(fn: () => void): void };
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, env: gitEnvironment(process.env, false) }).toString();

function repo(t: T, files: Record<string, string> = { "a.txt": "one\n" }): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "p2w-changes-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q");
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

test("porcelain: renames take their old path, statuses classify for the badges", () => {
  const entries = parsePorcelainV1("R  new.txt\0old.txt\0 M a.txt\0?? b.txt\0UU c.txt\0");
  assert.deepEqual(entries[0], { path: "new.txt", originalPath: "old.txt", indexStatus: "R", worktreeStatus: " " });
  assert.deepEqual(entries.map((e) => classifyStatus(e).status), ["renamed", "modified", "untracked", "conflict"]);
  assert.equal(classifyStatus({ path: "x", indexStatus: "A", worktreeStatus: "D" }).status, "deleted");
  assert.equal(classifyStatus({ path: "x", indexStatus: "A", worktreeStatus: " " }).code, "A");
});

test("status: files under the folder asked about, untracked lines counted as a new-file diff", async (t) => {
  const dir = repo(t, { "a.txt": "one\n", "sub/b.txt": "b\n" });
  writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
  writeFileSync(join(dir, "sub", "new.txt"), "x\ny");
  writeFileSync(join(dir, "sub", "bin.dat"), Buffer.from([1, 0, 2]));
  writeFileSync(join(dir, "sub", "empty.txt"), "");
  const all = await gitStatus(dir);
  assert.equal(all.isGitRepository, true);
  assert.equal(all.repositoryRoot, dir);
  assert.deepEqual(all.files.map((f) => [f.filePath.slice(dir.length + 1), f.status]).sort(), [
    ["a.txt", "modified"],
    ["sub/bin.dat", "untracked"],
    ["sub/empty.txt", "untracked"],
    ["sub/new.txt", "untracked"],
  ]);
  assert.equal(all.additions, 1 + 2, "a.txt's line, then x and y (no final newline counts)");
  const sub = await gitStatus(join(dir, "sub"));
  assert.deepEqual(sub.files.map((f) => f.filePath).sort(), [join(dir, "sub", "bin.dat"), join(dir, "sub", "empty.txt"), join(dir, "sub", "new.txt")]);
  assert.equal(sub.additions, 2);
  const plain = realpathSync(mkdtempSync(join(tmpdir(), "p2w-plain-")));
  t.after(() => rmSync(plain, { recursive: true, force: true }));
  assert.deepEqual(await gitStatus(plain), { isGitRepository: false, repositoryRoot: null, files: [], additions: 0, deletions: 0 });
});

test("status through a link reports files under the folder as it was given", async (t) => {
  const dir = repo(t);
  writeFileSync(join(dir, "a.txt"), "changed\n");
  const link = `${dir}-link`;
  symlinkSync(dir, link);
  t.after(() => unlinkSync(link));
  assert.deepEqual((await gitStatus(link)).files.map((f) => f.filePath), [join(link, "a.txt")]);
});

test("an aborted request stops the scan", async (t) => {
  const dir = repo(t);
  for (let i = 0; i < 1500; i++) writeFileSync(join(dir, `u${i}.txt`), "x\n");
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(gitStatus(dir, controller.signal));
});

test("diff: modified, untracked, deleted with its folder gone", async (t) => {
  const dir = repo(t, { "a.txt": "one\n", "gone/c.txt": "c\n" });
  writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
  writeFileSync(join(dir, "new.txt"), "fresh\n");
  rmSync(join(dir, "gone"), { recursive: true });
  const modified = await gitFileDiff(dir, join(dir, "a.txt"));
  assert.equal(modified.status, "modified");
  assert.match(modified.patch ?? "", /\n\+two/);
  const added = await gitFileDiff(dir, join(dir, "new.txt"));
  assert.equal(added.status, "untracked");
  assert.match(added.patch ?? "", /^diff --git a\/new.txt b\/new.txt\nnew file mode 100644\n--- \/dev\/null\n\+\+\+ b\/new.txt\n@@ -0,0 \+1,1 @@\n\+fresh$/);
  const deleted = await gitFileDiff(dir, join(dir, "gone", "c.txt"));
  assert.equal(deleted.status, "deleted");
  assert.match(deleted.patch ?? "", /\n-c/);
  assert.deepEqual(await gitFileDiff(dir, join(dir, "missing.txt")), { supported: false });
});

test("diff: a name with brackets is the file, not a pattern", async (t) => {
  const dir = repo(t, { "[id].tsx": "a\n", "i.tsx": "b\n", "d.tsx": "c\n" });
  writeFileSync(join(dir, "[id].tsx"), "a2\n");
  writeFileSync(join(dir, "i.tsx"), "b2\n");
  const diff = await gitFileDiff(dir, join(dir, "[id].tsx"));
  assert.match(diff.patch ?? "", /\[id\]\.tsx/);
  assert.doesNotMatch(diff.patch ?? "", /i\.tsx b\/i\.tsx/);
});

test("diff: a tracked file turned into a link is not its target's diff; large or binary new files are not shown", async (t) => {
  const dir = repo(t, { "a.txt": "one\n", "pic.bin": "x" });
  unlinkSync(join(dir, "a.txt"));
  writeFileSync(join(dir, "..", `${dir.split("/").pop()}-target.txt`), "secret\n");
  symlinkSync(join(dir, "..", `${dir.split("/").pop()}-target.txt`), join(dir, "a.txt"));
  t.after(() => rmSync(join(dir, "..", `${dir.split("/").pop()}-target.txt`), { force: true }));
  assert.equal((await gitFileDiff(dir, join(dir, "a.txt"))).supported, false);
  writeFileSync(join(dir, "big.txt"), "x".repeat(300 * 1024));
  assert.equal((await gitFileDiff(dir, join(dir, "big.txt"))).supported, false);
  writeFileSync(join(dir, "pic.bin"), Buffer.from([0, 1, 2, 0]));
  assert.equal((await gitFileDiff(dir, join(dir, "pic.bin"))).supported, false, "git says binary: no hunk");
});

test("diff: the file's own repository answers when the cwd holds several", async (t) => {
  const plain = realpathSync(mkdtempSync(join(tmpdir(), "p2w-many-")));
  t.after(() => rmSync(plain, { recursive: true, force: true }));
  const inner = join(plain, "inner");
  mkdirSync(inner);
  git(inner, "init", "-q");
  writeFileSync(join(inner, "x.txt"), "x\n");
  git(inner, "add", ".");
  git(inner, "commit", "-qm", "i");
  writeFileSync(join(inner, "x.txt"), "y\n");
  assert.equal((await gitFileDiff(plain, join(inner, "x.txt"))).status, "modified");
});
