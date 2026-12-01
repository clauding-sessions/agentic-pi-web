/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// POST /api/files: new folder, move, delete, uploads; and the @ file index.
// Ported from Pi Web's manage-, upload- and file-index route tests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { filesUrl, fixture } from "./test-support.ts";

const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;

function form(files: [string, string][], withPaths = true): FormData {
  const data = new FormData();
  for (const [path, content] of files) {
    data.append("files", new File([content], path.split("/").pop() ?? path));
    if (withPaths) data.append("paths", path);
  }
  return data;
}

test("new folder, rename, move and delete inside the project", async (t) => {
  const f = fixture(t);
  const made = await json(f.call(filesUrl(f.project, "type=mkdir"), { name: "docs" }));
  assert.equal(made.path, join(f.project, "docs"));
  assert.equal((await f.call(filesUrl(f.project, "type=mkdir"), { name: "docs" })).status, 409);
  for (const name of [".git", ".GIT.", "a/b", "..", ""]) assert.equal((await f.call(filesUrl(f.project, "type=mkdir"), { name })).status, 400, name);

  writeFileSync(join(f.project, "a.txt"), "a");
  const renamed = await json(f.call(filesUrl(join(f.project, "a.txt"), "type=move"), { destination: f.project, name: "b.txt" }));
  assert.equal(renamed.path, join(f.project, "b.txt"));
  await f.call(filesUrl(join(f.project, "b.txt"), "type=move"), { destination: join(f.project, "docs"), name: "b.txt" });
  assert.equal(readFileSync(join(f.project, "docs", "b.txt"), "utf8"), "a");
  writeFileSync(join(f.project, "b.txt"), "other");
  const taken = await f.call(filesUrl(join(f.project, "b.txt"), "type=move"), { destination: join(f.project, "docs"), name: "b.txt" });
  assert.equal(taken.status, 409, "a move never replaces");
  assert.equal((await f.call(filesUrl(join(f.project, "docs"), "type=move"), { destination: join(f.project, "docs"), name: "x" })).status, 400);
  assert.equal((await f.call(filesUrl(join(f.project, "b.txt"), "type=move"), { destination: f.outside, name: "b.txt" })).status, 403);

  assert.deepEqual(await json(f.call(filesUrl(join(f.project, "docs"), "type=delete"), {})), { ok: true });
  assert.equal(existsSync(join(f.project, "docs")), false);
  assert.equal((await f.call(filesUrl(join(f.project, "gone"), "type=delete"), {})).status, 404);
});

test("the project folder itself and .git are not the explorer's to change", async (t) => {
  const f = fixture(t);
  mkdirSync(join(f.project, ".git"));
  assert.equal((await f.call(filesUrl(f.project, "type=delete"), {})).status, 403);
  assert.equal((await f.call(filesUrl(join(f.project, ".git"), "type=delete"), {})).status, 403);
  assert.equal((await f.call(filesUrl(join(f.project, ".git"), "type=mkdir"), { name: "x" })).status, 403);
  assert.equal(existsSync(f.project), true);
});

test("a link is moved and deleted itself, never its target", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.outside, "keep.txt"), "k");
  symlinkSync(f.outside, join(f.project, "out"));
  await f.call(filesUrl(join(f.project, "out"), "type=move"), { destination: f.project, name: "renamed" });
  assert.equal(lstatSync(join(f.project, "renamed")).isSymbolicLink(), true);
  assert.deepEqual(await json(f.call(filesUrl(join(f.project, "renamed"), "type=delete"), {})), { ok: true });
  assert.equal(readFileSync(join(f.outside, "keep.txt"), "utf8"), "k");
});

test("uploads: files and a folder, conflicts asked first, then skipped or replaced", async (t) => {
  const f = fixture(t);
  const first = await json(f.call(filesUrl(f.project, "type=upload"), form([["a.txt", "A"], ["dir/sub/b.txt", "B"]])));
  assert.deepEqual(first, { uploaded: ["a.txt", "dir/sub/b.txt"], skipped: [], errors: [] });
  assert.equal(readFileSync(join(f.project, "dir", "sub", "b.txt"), "utf8"), "B");

  assert.deepEqual(await json(f.call(filesUrl(f.project, "type=upload-check"), { paths: ["a.txt", "dir/sub/b.txt", "new.txt"] })), {
    conflicts: ["a.txt", "dir/sub/b.txt"],
    nonReplaceable: [],
  });
  assert.deepEqual(await json(f.call(filesUrl(f.project, "type=upload-check"), { paths: ["dir"] })), { conflicts: ["dir"], nonReplaceable: ["dir"] });
  const refused = await f.call(filesUrl(f.project, "type=upload"), form([["a.txt", "A2"]]));
  assert.equal(refused.status, 409);
  assert.deepEqual((await json(refused)).conflicts, ["a.txt"]);
  assert.deepEqual(await json(f.call(filesUrl(f.project, "type=upload&conflict=skip"), form([["a.txt", "A2"]]))), { uploaded: [], skipped: ["a.txt"], errors: [] });

  execFileSync("chmod", ["640", join(f.project, "a.txt")]);
  await f.call(filesUrl(f.project, "type=upload&conflict=overwrite"), form([["a.txt", "A3"]]));
  assert.equal(readFileSync(join(f.project, "a.txt"), "utf8"), "A3");
  assert.equal(statSync(join(f.project, "a.txt")).mode & 0o777, 0o640, "a replaced file keeps its mode");

  const names = await json(f.call(filesUrl(f.project, "type=upload"), form([["plain.txt", "p"]], false)));
  assert.deepEqual(names.uploaded, ["plain.txt"]);
});

test("an upload never follows a link or reaches .git", async (t) => {
  const f = fixture(t);
  symlinkSync(f.outside, join(f.project, "out"));
  const linked = await f.call(filesUrl(f.project, "type=upload"), form([["out/x.txt", "x"]]));
  assert.equal(linked.status, 207);
  assert.deepEqual((await json(linked)).errors, [{ name: "out/x.txt", error: "out is not a folder" }]);
  assert.equal(existsSync(join(f.outside, "x.txt")), false);
  for (const paths of [["../x"], [".git/config"], ["/abs"], ["a", "a"], ["a", "a/b"], ["a\\b"]]) {
    const res = await f.call(filesUrl(f.project, "type=upload-check"), { paths });
    assert.equal(res.status, 400, paths.join(","));
  }
  assert.equal((await f.call(filesUrl(f.outside, "type=upload"), form([["x.txt", "x"]]))).status, 403);
  assert.equal((await f.call(filesUrl(join(f.project, "out"), "type=upload"), form([["x.txt", "x"]]))).status, 403);
});

test("the @ index: git's files without the ignored, else a walk without the name list", async (t) => {
  const f = fixture(t);
  const plain = join(f.project, "..", "plain");
  mkdirSync(join(plain, "node_modules"), { recursive: true });
  writeFileSync(join(plain, "node_modules", "x.js"), "");
  writeFileSync(join(plain, "main.py"), "");
  f.session("44444444-4444-4444-8444-444444444444", plain);
  writeFileSync(join(f.project, "tracked.ts"), "");
  writeFileSync(join(f.project, "untracked.md"), "");
  writeFileSync(join(f.project, ".gitignore"), "ignored.log\n");
  writeFileSync(join(f.project, "ignored.log"), "");
  execFileSync("git", ["init", "-q"], { cwd: f.project });
  execFileSync("git", ["add", "tracked.ts", ".gitignore"], { cwd: f.project });
  const listed = await json(f.call(`/api/file-index?cwd=${encodeURIComponent(f.project)}`));
  assert.deepEqual([...listed.files].sort(), [".gitignore", "tracked.ts", "untracked.md"]);
  assert.equal(listed.truncated, false);
  const found = await json(f.call(`/api/file-index?cwd=${encodeURIComponent(f.project)}&q=track`));
  assert.equal(found.matches[0].path, "tracked.ts");

  const walked = await json(f.call(`/api/file-index?cwd=${encodeURIComponent(plain)}`));
  assert.deepEqual(walked.files, ["main.py"]);

  assert.equal((await f.call(`/api/file-index?cwd=${encodeURIComponent(f.outside)}`)).status, 403);
  assert.equal((await f.call("/api/file-index?cwd=relative")).status, 400);
});
