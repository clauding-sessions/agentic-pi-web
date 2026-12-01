// New folder, move, rename, delete (from Pi Web's manage-route test).
import assert from "node:assert/strict";
import fs, { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileUrl, filesApp } from "./test-support.ts";

type T = Parameters<typeof filesApp>[0];

function fixture(t: T) {
  const app = filesApp(t);
  const root = mkdtempSync(join(app.base, "project-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.txt"), "a");
  writeFileSync(join(root, "b.txt"), "b");
  app.roots.allow(root);
  const call = (target: string, type: string, body: unknown = {}) => app.post(fileUrl(target, type), body);
  return { ...app, root, call };
}

test("mkdir, rename, move and delete inside the project", async (t) => {
  const { root, call } = fixture(t);
  assert.equal((await call(root, "mkdir", { name: "docs" })).status, 200);
  assert.ok(statSync(join(root, "docs")).isDirectory());
  assert.equal((await call(root, "mkdir", { name: "docs" })).status, 409);
  assert.equal((await call(join(root, "b.txt"), "move", { destination: root, name: "c.txt" })).status, 200);
  assert.equal(readFileSync(join(root, "c.txt"), "utf8"), "b");
  assert.equal((await call(join(root, "c.txt"), "move", { destination: join(root, "src"), name: "c.txt" })).status, 200);
  assert.ok(existsSync(join(root, "src", "c.txt")));
  assert.equal((await call(join(root, "src"), "delete")).status, 200);
  assert.equal(existsSync(join(root, "src")), false);
});

test("a move never replaces an existing entry", async (t) => {
  const { root, call } = fixture(t);
  writeFileSync(join(root, "src", "b.txt"), "other");
  assert.equal((await call(join(root, "b.txt"), "move", { destination: join(root, "src"), name: "b.txt" })).status, 409);
  assert.equal(readFileSync(join(root, "src", "b.txt"), "utf8"), "other");
  assert.equal(readFileSync(join(root, "b.txt"), "utf8"), "b");
});

test("refuses a folder into itself, paths in names, .git and `..`", async (t) => {
  const { root, call } = fixture(t);
  mkdirSync(join(root, "src", "inner"));
  assert.equal((await call(join(root, "src"), "move", { destination: join(root, "src", "inner"), name: "src" })).status, 400);
  assert.equal((await call(join(root, "b.txt"), "move", { destination: root, name: "../b.txt" })).status, 400);
  assert.equal((await call(root, "mkdir", { name: ".git" })).status, 400);
  assert.equal((await call(join(root, "b.txt"), "move", { destination: `${root}/src/..`, name: "x.txt" })).status, 403);
  // Bodies go through their schema first.
  assert.equal((await call(root, "mkdir", { name: 3 })).status, 400);
  assert.equal((await call(join(root, "b.txt"), "move", { destination: "relative", name: "x" })).status, 400);
  assert.equal((await call(root, "mkdir", "x")).status, 400);
});

test("refuses writes outside the roots and on a project folder", async (t) => {
  const { root, base, roots, call } = fixture(t);
  const outside = mkdtempSync(join(base, "outside-"));
  assert.equal((await call(join(root, "b.txt"), "move", { destination: outside, name: "b.txt" })).status, 403);
  assert.equal((await call(outside, "mkdir", { name: "x" })).status, 403);
  assert.ok(existsSync(join(root, "b.txt")));
  // A project folder nested in another (a worktree) belongs to the sidebar.
  mkdirSync(join(root, "wt"));
  roots.allow(join(root, "wt"));
  assert.equal((await call(join(root, "wt"), "delete")).status, 403);
  assert.ok(existsSync(join(root, "wt")));
});

test("a link is deleted itself, not its target", async (t) => {
  const { root, base, call } = fixture(t);
  const outside = mkdtempSync(join(base, "outside-"));
  writeFileSync(join(outside, "keep.txt"), "keep");
  symlinkSync(outside, join(root, "link"));
  assert.equal((await call(join(root, "link"), "delete")).status, 200);
  assert.equal(existsSync(join(root, "link")), false);
  assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "keep");
});

test("a move across disks says so", async (t) => {
  const { root, call } = fixture(t);
  t.mock.method(fs, "renameSync", () => {
    throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
  });
  const { status, data } = await call(join(root, "b.txt"), "move", { destination: join(root, "src"), name: "b.txt" });
  assert.equal(status, 400);
  assert.equal(data.error, "Cannot move between disks");
});

test(".git and anything in it are refused, in any case", async (t) => {
  const { root, call } = fixture(t);
  mkdirSync(join(root, ".git", "hooks"), { recursive: true });
  writeFileSync(join(root, ".git", "HEAD"), "ref");
  // `.GIT` and `.git.` are `.git` on a case-insensitive disk.
  for (const name of [".git", ".GIT", ".Git", ".git."]) {
    assert.equal((await call(join(root, name), "delete")).status, 403, name);
    assert.equal((await call(root, "mkdir", { name })).status, 400, name);
    assert.equal((await call(join(root, "b.txt"), "move", { destination: root, name })).status, 400, name);
  }
  assert.equal((await call(join(root, ".git", "HEAD"), "delete")).status, 403);
  assert.equal((await call(join(root, ".GIT", "HEAD"), "delete")).status, 403);
  assert.equal((await call(join(root, ".git", "HEAD"), "move", { destination: root, name: "HEAD" })).status, 403);
  assert.equal((await call(join(root, "b.txt"), "move", { destination: join(root, ".git", "hooks"), name: "pre-commit" })).status, 403);
  assert.equal((await call(join(root, ".git"), "mkdir", { name: "x" })).status, 403);
  assert.equal(readFileSync(join(root, ".git", "HEAD"), "utf8"), "ref");
  assert.equal(existsSync(join(root, ".git", "hooks", "pre-commit")), false);
  assert.ok(existsSync(join(root, "b.txt")));
});

test("a move onto a hard link of the same file is refused, not a silent no-op", async (t) => {
  const { root, call } = fixture(t);
  linkSync(join(root, "b.txt"), join(root, "y.txt"));
  assert.equal((await call(join(root, "b.txt"), "move", { destination: root, name: "y.txt" })).status, 409);
  assert.ok(existsSync(join(root, "b.txt")));
});

test("writes need a same-origin request with a JSON body", async (t) => {
  const { root, fetch } = fixture(t);
  const res = await fetch(fileUrl(root, "mkdir"), { method: "POST", headers: { "content-type": "text/plain" }, body: '{"name":"x"}' });
  assert.equal(res.status, 415);
  const cross = await fetch(fileUrl(root, "mkdir"), { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: '{"name":"x"}' });
  assert.equal(cross.status, 403);
  assert.equal(existsSync(join(root, "x")), false);
});
