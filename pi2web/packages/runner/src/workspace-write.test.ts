// What the orchestrator changes on this PC (1.6, T12.4/3): only inside the
// allowed folders, links resolved, the protected folders out; uploads in
// ordered chunks; worktrees only where the allowed folders reach; each change
// in the audit log.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RequestError } from "./control-error.ts";
import { WorkspaceWriter } from "./workspace-write.ts";

function setup(t: { after(fn: () => unknown): void }, folders?: (root: string) => string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p2w-write-")));
  const project = join(root, "project");
  const secret = join(root, "secret");
  const keys = join(project, "keys");
  mkdirSync(keys, { recursive: true });
  mkdirSync(secret);
  writeFileSync(join(keys, "id"), "key");
  symlinkSync(secret, join(project, "out"));
  const events: { event: string; fields: unknown }[] = [];
  const writer = new WorkspaceWriter({
    folders: () => folders?.(root) ?? [project],
    protectedFolders: () => [keys],
    audit: { record: (event, fields) => events.push({ event, fields }) },
  });
  t.after(() => {
    writer.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, project, secret, keys, writer, events };
}

const refused = (code: string) => (error: unknown) => error instanceof RequestError && error.code === code;
const base64 = (text: string) => Buffer.from(text).toString("base64");

test("mkdir, move and delete stay inside the allowed folder and are audited", async (t) => {
  const { project, secret, keys, writer, events } = setup(t);
  const made = await writer.answer("files.mkdir", { parent: project, name: "docs" });
  assert.equal(made.path, join(project, "docs"));
  writeFileSync(join(project, "a.txt"), "a");
  const moved = await writer.answer("files.move", { path: join(project, "a.txt"), destination: made.path, name: "b.txt" });
  assert.equal(moved.path, join(project, "docs", "b.txt"));
  await assert.rejects(writer.answer("files.move", { path: moved.path, destination: project, name: "out" }), refused("conflict"));
  await writer.answer("files.delete", { path: made.path });
  assert.equal(existsSync(made.path), false);
  assert.deepEqual(events.map((e) => e.event), ["files.mkdir", "files.move", "files.delete"]);

  // Outside the folder, through a link out of it, or into a protected folder: refused, nothing written.
  await assert.rejects(writer.answer("files.mkdir", { parent: secret, name: "x" }), refused("not_allowed"));
  await assert.rejects(writer.answer("files.mkdir", { parent: join(project, "out"), name: "x" }), refused("not_allowed"));
  await assert.rejects(writer.answer("files.mkdir", { parent: keys, name: "x" }), refused("not_allowed"));
  await assert.rejects(writer.answer("files.delete", { path: join(keys, "id") }), refused("not_allowed"));
  await assert.rejects(writer.answer("files.delete", { path: project }), refused("not_allowed"));
  assert.equal(existsSync(join(secret, "x")), false);
  assert.equal(existsSync(join(keys, "id")), true);
  assert.equal(events.length, 3);
});

test("upload: chunks in order make the file with the last one; a replace needs the flag; out of order drops it", async (t) => {
  const { project, keys, writer, events } = setup(t);
  writeFileSync(join(project, "old.txt"), "old");
  const check = await writer.answer("files.uploadCheck", { folder: project, paths: ["old.txt", "new/a.txt", "out"] });
  assert.deepEqual(check, { conflicts: ["old.txt", "out"], nonReplaceable: ["out"] });

  const chunk = { folder: project, path: "new/a.txt", uploadId: "upload-1", replace: false };
  await writer.answer("files.upload", { ...chunk, offset: 0, data: base64("hello "), last: false });
  assert.equal(existsSync(join(project, "new", "a.txt")), false);
  await writer.answer("files.upload", { ...chunk, offset: 6, data: base64("world"), last: true });
  assert.equal(readFileSync(join(project, "new", "a.txt"), "utf8"), "hello world");

  const again = { folder: project, path: "old.txt", offset: 0, data: base64("new"), last: true };
  await assert.rejects(writer.answer("files.upload", { ...again, uploadId: "upload-2", replace: false }), refused("conflict"));
  await writer.answer("files.upload", { ...again, uploadId: "upload-3", replace: true });
  assert.equal(readFileSync(join(project, "old.txt"), "utf8"), "new");

  await writer.answer("files.upload", { ...chunk, path: "c.txt", uploadId: "upload-4", offset: 0, data: base64("ab"), last: false });
  await assert.rejects(writer.answer("files.upload", { ...chunk, path: "c.txt", uploadId: "upload-4", offset: 5, data: base64("x"), last: true }), refused("invalid_params"));
  await assert.rejects(writer.answer("files.upload", { ...chunk, path: "c.txt", uploadId: "upload-4", offset: 2, data: base64("x"), last: true }), refused("invalid_params"));
  assert.equal(existsSync(join(project, "c.txt")), false);

  await assert.rejects(writer.answer("files.upload", { ...chunk, folder: keys, path: "x", uploadId: "upload-5", offset: 0, data: base64("x"), last: true }), refused("not_allowed"));
  await assert.rejects(writer.answer("files.upload", { ...chunk, path: "../x", uploadId: "upload-6", offset: 0, data: base64("x"), last: true }), refused("invalid_params"));
  assert.deepEqual(events.map((e) => e.event), ["files.upload", "files.upload"]);
});

test("index: a folder's files without the protected ones", async (t) => {
  const { project, writer } = setup(t);
  writeFileSync(join(project, "a.txt"), "a");
  mkdirSync(join(project, "src"));
  writeFileSync(join(project, "src", "b.ts"), "b");
  const index = await writer.answer("files.index", { cwd: project });
  assert.deepEqual(index.files.sort(), ["a.txt", "src/b.ts"]);
  assert.equal(index.truncated, false);
});

function gitRepo(path: string): void {
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", path, ...args], { stdio: "ignore" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(path, "README.md"), "x");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
}

test("worktrees: added only when `<repo>-worktrees` is in an allowed folder; a dirty one is removed only with force", async (t) => {
  const { root, writer, events } = setup(t, (r) => [join(r, "work")]);
  const repo = join(root, "work", "repo");
  gitRepo(repo);
  const listed = await writer.answer("worktree.list", { cwd: repo });
  assert.equal(listed.isGit, true);
  assert.equal(listed.mainPath, repo);

  const created = await writer.answer("worktree.add", { cwd: repo, branch: "feature" });
  assert.equal(created.path, join(root, "work", "repo-worktrees", "feature"));
  assert.deepEqual((await writer.answer("worktree.list", { cwd: repo })).worktrees.map((w) => w.path), [repo, created.path]);
  writeFileSync(join(created.path, "change.txt"), "x");
  await assert.rejects(writer.answer("worktree.remove", { cwd: repo, path: created.path, force: false }), refused("conflict"));
  await writer.answer("worktree.remove", { cwd: repo, path: created.path, force: true });
  assert.equal(existsSync(created.path), false);
  assert.deepEqual(events.map((e) => e.event), ["worktree.add", "worktree.remove"]);
});

test("worktrees: a repository at the top of the allowed folder gets none (its worktrees would lie outside)", async (t) => {
  const { root, writer } = setup(t, (r) => [join(r, "repo")]);
  const repo = join(root, "repo");
  gitRepo(repo);
  await assert.rejects(writer.answer("worktree.add", { cwd: repo, branch: "feature" }), refused("not_allowed"));
  assert.equal(existsSync(join(root, "repo-worktrees")), false);
});
