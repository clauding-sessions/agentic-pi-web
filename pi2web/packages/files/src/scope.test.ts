import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChosenFolders, MAX_FOLDERS } from "./chosen-folders.ts";
import { FileError, hasParentSegment, isWithin, pathFromSegments, resolveExistingPath, samePath } from "./paths.ts";
import { FileScope } from "./scope.ts";

type T = { after(fn: () => unknown): void };
function tree(t: T) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-scope-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const dir of ["root/src", "other", "outside"]) mkdirSync(join(base, dir), { recursive: true });
  writeFileSync(join(base, "outside/secret"), "s");
  return base;
}

test("paths: segments decoded one by one; encoded slashes, dots and NUL refused", () => {
  assert.equal(pathFromSegments(["home", "u", "a%20b.txt"]), "/home/u/a b.txt");
  assert.equal(pathFromSegments(["", "home", "", "x"]), "/home/x");
  for (const bad of [["a%2F..%2Fb"], ["%2E%2E"], ["."], ["a%00b"]]) {
    assert.throws(() => pathFromSegments(bad), (e: unknown) => e instanceof FileError && e.status === 403, bad[0]);
  }
  assert.throws(() => pathFromSegments(["%E0%A4%A"]), (e: unknown) => e instanceof FileError && e.status === 400);
  assert.equal(hasParentSegment("/a/b/../c"), true);
  assert.equal(hasParentSegment("/a/b..c"), false);
  assert.equal(isWithin("/a/b", "/a"), true);
  assert.equal(isWithin("/ab", "/a"), false);
  assert.equal(isWithin("/", "/"), true);
  assert.ok(samePath("/a/b/", "/a//b"));
});

test("resolveExistingPath names a folder by its real path, the missing rest as written", (t) => {
  const base = tree(t);
  symlinkSync(join(base, "root"), join(base, "via"));
  assert.equal(resolveExistingPath(join(base, "via/src/new/file.txt")), join(base, "root/src/new/file.txt"));
});

test("an existing path counts only where it resolves: a link out of a root does not", async (t) => {
  const base = tree(t);
  symlinkSync(join(base, "outside"), join(base, "root/out"));
  symlinkSync(join(base, "other"), join(base, "root/to-other"));
  const scope = new FileScope(async () => [join(base, "root"), join(base, "other"), "relative/ignored"], { readOutsideRoots: false });
  assert.deepEqual(await scope.roots(), [join(base, "root"), join(base, "other")]);
  assert.equal(await scope.allows(join(base, "root/src")), true);
  assert.equal(await scope.allows(join(base, "root/out")), false);
  assert.equal(await scope.allows(join(base, "root/out/secret")), false);
  assert.equal(await scope.allows(join(base, "root/to-other")), true, "a link into another root");
  assert.equal(await scope.allows(`${base}/root/src/..`), false, "`..` is refused before anything resolves");
  assert.equal(await scope.allows(join(base, "root/missing")), false);
  assert.equal(await scope.allows(join(base, "outside")), false);
});

test("a root reached through a link is resolved afresh on every check", async (t) => {
  const base = tree(t);
  const link = join(base, "current");
  symlinkSync(join(base, "root"), link);
  const scope = new FileScope(async () => [link], { readOutsideRoots: false });
  assert.equal(await scope.containsExisting(join(base, "root/src")), true);
  rmSync(link);
  symlinkSync(join(base, "other"), link);
  assert.equal(await scope.containsExisting(join(base, "root/src")), false);
});

test("chosen folders last, 0600, newest last, at most MAX_FOLDERS; a broken file counts as empty", async (t) => {
  const base = tree(t);
  const state = join(base, "state");
  const store = new ChosenFolders(join(state, "file-roots.json"));
  await store.add("/one");
  await store.add("/two");
  await store.add("/one");
  assert.deepEqual(await store.list(), ["/two", "/one"]);
  assert.equal(statSync(join(state, "file-roots.json")).mode & 0o777, 0o600);
  assert.deepEqual(await new ChosenFolders(join(state, "file-roots.json")).list(), ["/two", "/one"]);
  await assert.rejects(store.add("relative"));
  await assert.rejects(store.add("/a/../b"));
  for (let i = 0; i < MAX_FOLDERS + 5; i++) await store.add(`/f${i}`);
  const list = await store.list();
  assert.equal(list.length, MAX_FOLDERS);
  assert.equal(list.at(-1), `/f${MAX_FOLDERS + 4}`);

  writeFileSync(join(state, "broken.json"), "{not json");
  assert.deepEqual(await new ChosenFolders(join(state, "broken.json")).list(), []);
  writeFileSync(join(state, "foreign.json"), JSON.stringify({ folders: ["/ok", "rel", 7, "/x/../y"] }));
  assert.deepEqual(await new ChosenFolders(join(state, "foreign.json")).list(), ["/ok"]);
  symlinkSync(join(state, "foreign.json"), join(state, "link.json"));
  assert.deepEqual(await new ChosenFolders(join(state, "link.json")).list(), [], "never through a link");
  assert.ok(readFileSync(join(state, "file-roots.json"), "utf8").includes('"version": 1'));
});

test("chosen folders: one store per state directory", () => {
  assert.equal(ChosenFolders.at("/s1"), ChosenFolders.at("/s1"));
  assert.notEqual(ChosenFolders.at("/s1"), ChosenFolders.at("/s2"));
});

test("an unreadable chosen-folders file counts as empty", { skip: process.getuid?.() === 0 ? "root reads everything" : false }, async (t) => {
  const base = tree(t);
  const path = join(base, "locked.json");
  writeFileSync(path, JSON.stringify({ folders: ["/a"] }));
  chmodSync(path, 0);
  assert.deepEqual(await new ChosenFolders(path).list(), []);
});
