// From Pi Web's lib/file-access.test.mjs and lib/paths.test.mjs (POSIX only now),
// and the allow-list itself (access.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { hasParentDirectorySegment, isExistingPathWithinRoots, isPathWithinRoots, resolveExistingPath, samePath } from "./paths.ts";
import { FileAccess, RootGrants } from "./access.ts";

function tempBase(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p2w-file-access-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

test("falls back to another canonical root and resolves that root afresh on each check", async (t) => {
  const base = tempBase(t);
  const allowed = path.join(base, "allowed");
  const destination = path.join(base, "destination");
  const other = path.join(base, "other");
  for (const dir of [allowed, destination, other]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(destination, "file.txt"), "file");
  const link = path.join(allowed, "link");
  const alias = path.join(base, "alias");
  fs.symlinkSync(destination, link, "dir");
  fs.symlinkSync(destination, alias, "dir");
  const target = path.join(link, "file.txt");
  const roots = new Set([path.join(base, "stale"), allowed, alias]);

  assert.equal(await isExistingPathWithinRoots(target, roots), true);
  fs.rmSync(alias);
  fs.symlinkSync(other, alias, "dir");
  assert.equal(await isExistingPathWithinRoots(target, roots), false);
  assert.equal(await isExistingPathWithinRoots(path.join(allowed, "missing.txt"), roots), false);
});

test("rejects an existing path that escapes an allowed root through a symlink", async (t) => {
  const base = tempBase(t);
  const allowed = path.join(base, "allowed");
  const outside = path.join(base, "outside");
  fs.mkdirSync(allowed);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  fs.symlinkSync(outside, path.join(allowed, "link"), "dir");
  const target = path.join(allowed, "link", "secret.txt");

  assert.equal(isPathWithinRoots(target, [allowed]), true);
  assert.equal(await isExistingPathWithinRoots(target, [allowed]), false);
});

test("rejects a `..` that climbs out beside a link's target", async (t) => {
  const base = tempBase(t);
  const allowed = path.join(base, "allowed");
  const outside = path.join(base, "outside");
  fs.mkdirSync(allowed);
  fs.mkdirSync(path.join(outside, "linked"), { recursive: true });
  fs.symlinkSync(path.join(outside, "linked"), path.join(allowed, "link"), "dir");

  // realpath reads `allowed/link/..` as `allowed`; opening it lists `outside`.
  assert.equal(await isExistingPathWithinRoots(`${allowed}/link/..`, [allowed]), false);
  assert.equal(await isExistingPathWithinRoots(path.join(allowed, "link"), [allowed, outside]), true);
  assert.equal(hasParentDirectorySegment("/a/b/../c"), true);
  assert.equal(hasParentDirectorySegment("/a/..b/c.."), false);
  assert.equal(hasParentDirectorySegment("/a/b\\..\\c"), false);
});

test("a root is not a prefix: /p does not hold /p2", () => {
  assert.equal(isPathWithinRoots("/p2/x", ["/p"]), false);
  assert.equal(isPathWithinRoots("/p/x", ["/p/"]), true);
  assert.equal(isPathWithinRoots("/p", ["/p"]), true);
});

test("samePath ignores a trailing slash and `.` segments, not case", () => {
  assert.equal(samePath("/repo/", "/repo"), true);
  assert.equal(samePath("/repo/./sub", "/repo/sub"), true);
  assert.equal(samePath("/Repo", "/repo"), false);
  assert.equal(samePath("", "/repo"), false);
});

test("resolveExistingPath names a folder by the path the filesystem gives it", async (t) => {
  const base = tempBase(t);
  fs.mkdirSync(path.join(base, "real"));
  fs.symlinkSync(path.join(base, "real"), path.join(base, "alias"), "dir");
  assert.equal(resolveExistingPath(path.join(base, "alias", "gone", "x.txt")), path.join(base, "real", "gone", "x.txt"));
});

test("FileAccess: session folders and grants, refreshed when a grant arrives; `..` and relative paths refused", async (t) => {
  const base = tempBase(t);
  const project = path.join(base, "project");
  const picked = path.join(base, "picked");
  fs.mkdirSync(project);
  fs.mkdirSync(picked);
  let asked = 0;
  const access = new FileAccess(async () => {
    asked++;
    return [project, "relative/ignored"];
  }, new RootGrants());

  assert.equal(await access.allows(path.join(project, "a.txt")), true);
  assert.equal(await access.allows(path.join(picked, "a.txt")), false);
  assert.equal(await access.allows(`${project}/../picked`), false);
  assert.equal(await access.allows("relative/ignored/x"), false);
  assert.equal(asked, 1, "the roots are reused for a few seconds");

  access.grant(picked);
  assert.equal(await access.allowsExisting(picked), true);
  assert.equal(await access.allowsExisting(path.join(picked, "missing")), false);
  assert.equal(asked, 2, "a grant rebuilds the list");
});
