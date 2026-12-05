/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { filesApp, filesUrl } from "../test-support.ts";

type App = Awaited<ReturnType<typeof filesApp>>;

const manage = async (app: App, target: string, type: string, body: object = {}) => {
  const res = await app.call(filesUrl(target, `type=${type}`), body);
  return { status: res.status, data: (await res.json()) as any };
};

function upload(app: App, directory: string, strategy: string, files: [name: string, content: string][], paths: string[] = []) {
  const form = new FormData();
  for (const [name, content] of files) form.append("files", new File([content], name));
  for (const p of paths) form.append("paths", p);
  return app.raw(filesUrl(directory, `type=upload&conflict=${strategy}`), { method: "POST", body: form });
}

test("new folder, rename, move and delete inside the project", async (t) => {
  const app = await filesApp(t);
  const { root, write } = app;
  write(join(root, "b.txt"), "b");
  mkdirSync(join(root, "src"));
  assert.deepEqual(await manage(app, root, "mkdir", { name: "docs" }), { status: 200, data: { path: join(root, "docs") } });
  assert.equal((await manage(app, root, "mkdir", { name: "docs" })).status, 409);
  assert.equal((await manage(app, join(root, "b.txt"), "move", { destination: root, name: "c.txt" })).status, 200);
  assert.equal(readFileSync(join(root, "c.txt"), "utf8"), "b");
  assert.equal((await manage(app, join(root, "c.txt"), "move", { destination: join(root, "src"), name: "c.txt" })).status, 200);
  assert.ok(existsSync(join(root, "src", "c.txt")));
  assert.deepEqual(await manage(app, join(root, "src"), "delete"), { status: 200, data: { ok: true } });
  assert.equal(existsSync(join(root, "src")), false);
});

test("a move never replaces, not even a hard link of the same file", async (t) => {
  const app = await filesApp(t);
  const { root, write } = app;
  write(join(root, "b.txt"), "b");
  write(join(root, "src/b.txt"), "other");
  assert.equal((await manage(app, join(root, "b.txt"), "move", { destination: join(root, "src"), name: "b.txt" })).status, 409);
  assert.equal(readFileSync(join(root, "src/b.txt"), "utf8"), "other");
  linkSync(join(root, "b.txt"), join(root, "hard.txt"));
  assert.equal((await manage(app, join(root, "b.txt"), "move", { destination: root, name: "hard.txt" })).status, 409);
  assert.ok(existsSync(join(root, "b.txt")));
});

test("refuses a folder into itself, a path as a name, `..`, writes outside and on a project folder", async (t) => {
  const app = await filesApp(t);
  const { base, root, write } = app;
  write(join(root, "b.txt"), "b");
  mkdirSync(join(root, "src/inner"), { recursive: true });
  assert.equal((await manage(app, join(root, "src"), "move", { destination: join(root, "src/inner"), name: "src" })).status, 400);
  assert.equal((await manage(app, join(root, "b.txt"), "move", { destination: root, name: "../b.txt" })).status, 400);
  assert.equal((await manage(app, join(root, "b.txt"), "move", { destination: `${root}/src/..`, name: "x.txt" })).status, 403);
  mkdirSync(join(base, "outside"));
  assert.equal((await manage(app, join(root, "b.txt"), "move", { destination: join(base, "outside"), name: "b.txt" })).status, 403);
  assert.equal((await manage(app, join(base, "outside"), "mkdir", { name: "x" })).status, 403);
  assert.equal((await manage(app, root, "delete")).status, 403, "the project folder itself");
  assert.ok(existsSync(join(root, "b.txt")));
  assert.equal((await manage(app, root, "mkdir", { name: 7 })).status, 400);
});

test(".git and anything in it are refused, in any case", async (t) => {
  const app = await filesApp(t);
  const { root, write } = app;
  write(join(root, "b.txt"), "b");
  write(join(root, ".git/HEAD"), "ref");
  for (const name of [".git", ".GIT", ".git."]) {
    assert.equal((await manage(app, root, "mkdir", { name })).status, 400, name);
    assert.equal((await manage(app, join(root, "b.txt"), "move", { destination: root, name })).status, 400, name);
  }
  assert.equal((await manage(app, join(root, ".git"), "delete")).status, 403);
  assert.equal((await manage(app, join(root, ".git/HEAD"), "delete")).status, 403);
  assert.equal((await manage(app, join(root, ".git/HEAD"), "move", { destination: root, name: "HEAD" })).status, 403);
  assert.equal((await manage(app, join(root, "b.txt"), "move", { destination: join(root, ".git"), name: "hooks" })).status, 403);
  assert.equal(readFileSync(join(root, ".git/HEAD"), "utf8"), "ref");
});

test("a link is deleted itself, never its target", async (t) => {
  const app = await filesApp(t);
  const { base, root, write } = app;
  write(join(base, "outside/keep.txt"), "keep");
  symlinkSync(join(base, "outside"), join(root, "link"));
  assert.equal((await manage(app, join(root, "link"), "delete")).status, 200);
  assert.equal(existsSync(join(root, "link")), false);
  assert.equal(readFileSync(join(base, "outside/keep.txt"), "utf8"), "keep");
});

test("an upload writes new files, and asks, skips or replaces on a conflict", async (t) => {
  const app = await filesApp(t);
  const { root, write } = app;
  const existing = write(join(root, "important.txt"), "original");
  const conflict = await upload(app, root, "error", [["important.txt", "new"]]);
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: "One or more files already exist", conflicts: ["important.txt"], nonReplaceable: [] });
  const skipped = await upload(app, root, "skip", [["important.txt", "new"], ["fresh.txt", "fresh"]]);
  assert.deepEqual(await skipped.json(), { uploaded: ["fresh.txt"], skipped: ["important.txt"], errors: [] });
  assert.equal(readFileSync(existing, "utf8"), "original");
  const replaced = await upload(app, root, "overwrite", [["important.txt", "replacement"]]);
  assert.equal(replaced.status, 200);
  assert.equal(readFileSync(existing, "utf8"), "replacement");
  assert.deepEqual(readdirSync(root).sort(), ["fresh.txt", "important.txt"], "no staging folder is left");
});

test("a replaced file keeps its permissions", async (t) => {
  const app = await filesApp(t);
  const file = app.write(join(app.root, "run.sh"), "old");
  const { chmodSync } = await import("node:fs");
  chmodSync(file, 0o751);
  await upload(app, app.root, "overwrite", [["run.sh", "new"]]);
  assert.equal(statSync(file).mode & 0o777, 0o751);
});

test("a folder upload writes each file at its path; unsafe paths are refused before anything is written", async (t) => {
  const app = await filesApp(t);
  const { base, root } = app;
  const paths = ["data/a.csv", "data/sub/b.csv"];
  const done = await upload(app, root, "error", [["a.csv", "rows"], ["b.csv", "rows"]], paths);
  assert.deepEqual(await done.json(), { uploaded: paths, skipped: [], errors: [] });
  assert.equal(readFileSync(join(root, "data/sub/b.csv"), "utf8"), "rows");
  const check = await app.call(filesUrl(root, "type=upload-check"), { paths: [...paths, "data/new.csv"] });
  assert.deepEqual(await check.json(), { conflicts: paths, nonReplaceable: [] });
  for (const unsafe of ["../escape.txt", "/abs.txt", "data/../../escape.txt", ".git/hooks/pre-commit", "a\\b"]) {
    assert.equal((await upload(app, root, "error", [["ok.txt", "x"], ["x.txt", "x"]], ["ok.txt", unsafe])).status, 400, unsafe);
    assert.equal((await app.call(filesUrl(root, "type=upload-check"), { paths: [unsafe] })).status, 400, unsafe);
  }
  assert.equal((await upload(app, root, "error", [["a.txt", "x"], ["b.txt", "x"]], ["a.txt"])).status, 400, "a path for each file");
  assert.equal(existsSync(join(root, "ok.txt")), false);
  assert.equal(existsSync(join(base, "escape.txt")), false);
});

test("an upload never writes through a link, into a file on its way, or over a folder or link", async (t) => {
  const app = await filesApp(t);
  const { base, root, write } = app;
  write(join(root, "important.txt"), "x");
  mkdirSync(join(base, "outside"));
  symlinkSync(join(base, "outside"), join(root, "linked"));
  mkdirSync(join(root, "folder"));
  const res = await upload(app, root, "overwrite", [["x", "1"], ["y", "2"], ["z", "3"]], ["linked/x.txt", "important.txt/y.txt", "fine/z.txt"]);
  assert.equal(res.status, 207);
  assert.deepEqual(await res.json(), {
    uploaded: ["fine/z.txt"],
    skipped: [],
    errors: [
      { name: "linked/x.txt", error: "linked is not a folder" },
      { name: "important.txt/y.txt", error: "important.txt is not a folder" },
    ],
  });
  const over = await upload(app, root, "overwrite", [["f", "4"], ["l", "5"]], ["folder", "linked"]);
  assert.deepEqual(((await over.json()) as any).errors, [
    { name: "folder", error: "Cannot replace a folder or link" },
    { name: "linked", error: "Cannot replace a folder or link" },
  ]);
  assert.deepEqual(readdirSync(join(base, "outside")), []);
  assert.ok(lstatSync(join(root, "linked")).isSymbolicLink());
});

test("uploads total 100 MB at most; a folder outside the roots takes none", async (t) => {
  const app = await filesApp(t);
  const form = new FormData();
  form.append("files", new File([new Uint8Array(60 * 1024 * 1024)], "a.bin"));
  form.append("files", new File([new Uint8Array(60 * 1024 * 1024)], "b.bin"));
  const res = await app.raw(filesUrl(app.root, "type=upload"), { method: "POST", body: form });
  assert.equal(res.status, 413);
  assert.deepEqual(readdirSync(app.root), []);
  mkdirSync(join(app.base, "elsewhere"));
  assert.equal((await upload(app, join(app.base, "elsewhere"), "error", [["a.txt", "a"]])).status, 403);
});

test("allowing a link's target makes it browsable, and only the target the listing showed", async (t) => {
  const app = await filesApp(t);
  const { base, root, write } = app;
  write(join(base, "shared/notes.txt"), "n");
  mkdirSync(join(base, "other"));
  symlinkSync(join(base, "shared"), join(root, "shared"));
  assert.equal((await app.call(filesUrl(join(root, "shared"), "type=list"))).status, 403);
  assert.equal((await manage(app, join(root, "shared"), "allow-link", { target: join(base, "other") })).status, 409);
  mkdirSync(join(root, "plain"));
  assert.equal((await manage(app, join(root, "plain"), "allow-link", { target: join(root, "plain") })).status, 400, "not a link");
  assert.equal((await manage(app, join(base, "other"), "allow-link", { target: join(base, "other") })).status, 403, "outside the roots");
  assert.deepEqual(await manage(app, join(root, "shared"), "allow-link", { target: join(base, "shared") }), { status: 200, data: { path: join(base, "shared") } });
  const listed = await app.call(filesUrl(join(root, "shared"), "type=list"));
  assert.equal(listed.status, 200);
  assert.deepEqual(((await listed.json()) as any).entries.map((e: any) => e.name), ["notes.txt"]);
  // It lasts: the choice is saved in Pi2Web's state.
  assert.match(readFileSync(join(app.stateDir, "file-roots.json"), "utf8"), /shared/);
  assert.equal(statSync(join(app.stateDir, "file-roots.json")).mode & 0o777, 0o600);
});

test("JSON requests are refused without the JSON type (no form posts)", async (t) => {
  const app = await filesApp(t);
  const res = await app.raw(filesUrl(app.root, "type=mkdir"), { method: "POST", body: "name=x", headers: { "content-type": "application/x-www-form-urlencoded" } });
  assert.equal(res.status, 415);
});
