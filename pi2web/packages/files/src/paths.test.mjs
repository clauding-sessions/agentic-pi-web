// Taken over from Pi Web (lib/file-access.test.mjs, the path-security checks). Linux and macOS only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

async function loadSubject() {
  return import("./paths.ts");
}

test("resolves the target first and stops at the first matching lexical root", async (t) => {
  const { isExistingWithinRoots } = await loadSubject();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-file-access-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const allowed = path.join(base, "allowed");
  const target = path.join(allowed, "file.txt");
  const missing = path.join(allowed, "missing.txt");
  fs.mkdirSync(allowed);
  fs.writeFileSync(target, "file");
  const roots = new Set([path.join(base, "unrelated"), allowed, base]);
  const realpathSync = fs.realpathSync;
  const calls = [];
  t.mock.method(fs, "realpathSync", (name) => {
    calls.push(name);
    return realpathSync(name);
  });

  assert.equal(isExistingWithinRoots(target, roots), true);
  assert.deepEqual(calls.splice(0), [target, allowed]);
  assert.equal(isExistingWithinRoots(missing, roots), false);
  assert.deepEqual(calls, [missing]);
});

test("falls back to another canonical root and resolves that root afresh on each check", async (t) => {
  const { isExistingWithinRoots } = await loadSubject();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-file-access-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const allowed = path.join(base, "allowed");
  const destination = path.join(base, "destination");
  const other = path.join(base, "other");
  for (const dir of [allowed, destination, other]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(destination, "file.txt"), "file");
  const linkType = "dir";
  const link = path.join(allowed, "link");
  const alias = path.join(base, "alias");
  fs.symlinkSync(destination, link, linkType);
  fs.symlinkSync(destination, alias, linkType);
  const target = path.join(link, "file.txt");
  const roots = new Set([path.join(base, "stale"), allowed, alias]);

  assert.equal(isExistingWithinRoots(target, roots), true);
  fs.rmSync(alias);
  fs.symlinkSync(other, alias, linkType);
  assert.equal(isExistingWithinRoots(target, roots), false);
});

test("rejects an existing path that escapes an allowed root through a symlink", async (t) => {
  const { isExistingWithinRoots, isWithinRoots } = await loadSubject();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-file-access-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const allowed = path.join(base, "allowed");
  const outside = path.join(base, "outside");
  fs.mkdirSync(allowed);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  const link = path.join(allowed, "link");
  fs.symlinkSync(outside, link, "dir");
  const target = path.join(link, "secret.txt");
  const roots = new Set([allowed]);

  assert.equal(isWithinRoots(target, roots), true);
  assert.equal(isExistingWithinRoots(target, roots), false);
});

test("rejects a `..` that climbs out beside a link's target", async (t) => {
  const { hasParentSegment, isExistingWithinRoots } = await loadSubject();
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-file-access-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const allowed = path.join(base, "allowed");
  const outside = path.join(base, "outside");
  fs.mkdirSync(allowed);
  fs.mkdirSync(path.join(outside, "linked"), { recursive: true });
  fs.symlinkSync(path.join(outside, "linked"), path.join(allowed, "link"), "dir");
  const roots = new Set([allowed]);

  // realpathSync reads `allowed/link/..` as `allowed`; opening it lists `outside`.
  const climb = `${allowed}${path.sep}link${path.sep}..`;
  assert.equal(isExistingWithinRoots(climb, roots), false);
  assert.equal(isExistingWithinRoots(path.join(allowed, "link"), new Set([allowed, outside])), true);

  assert.equal(hasParentSegment("/a/b/../c"), true);
  assert.equal(hasParentSegment("/a/..b/c.."), false);
  assert.equal(hasParentSegment("/a/b\\..\\c"), false);
});
