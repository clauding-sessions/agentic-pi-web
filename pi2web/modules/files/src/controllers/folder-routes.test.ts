/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { defaultFolder, expandFolder } from "../services/folder-service.ts";
import { fileManagerCommand, fileManagerPlatform, windowsPathForWsl } from "../services/file-manager-service.ts";
import { filesApp, filesUrl } from "../test-support.ts";

const json = async (res: Response | Promise<Response>) => {
  const r = await res;
  return { status: r.status, body: (await r.json()) as any };
};

test("validate: a picked folder becomes a file root, with its project; ~ expands; relative, missing and files are refused", async (t) => {
  const { base, call } = await filesApp(t);
  const picked = join(base, "picked");
  mkdirSync(picked);
  assert.equal((await call(filesUrl(picked, "type=list"))).status, 403, "not a root before");
  const valid = await json(call("/api/cwd/validate", { cwd: `  ${picked}  ` }));
  assert.deepEqual(valid, { status: 200, body: { success: true, cwd: picked, projectRoot: picked, projectKey: picked } });
  assert.equal((await call(filesUrl(picked, "type=list"))).status, 200, "browsable after");
  assert.equal((await json(call("/api/cwd/validate", { cwd: "~" }))).body.cwd, base);
  assert.deepEqual(await json(call("/api/cwd/validate", { cwd: "relative/dir" })), { status: 400, body: { error: "Path must be absolute" } });
  assert.deepEqual(await json(call("/api/cwd/validate", { cwd: join(base, "missing") })), { status: 400, body: { error: "Folder not found" } });
  writeFileSync(join(base, "file.txt"), "");
  assert.deepEqual(await json(call("/api/cwd/validate", { cwd: join(base, "file.txt") })), { status: 400, body: { error: "Not a folder" } });
  assert.equal((await call("/api/cwd/validate", { cwd: "" })).status, 400);
});

test("browse lists the folders of any folder by its real path, links to folders too; it creates one folder", async (t) => {
  const { base, call } = await filesApp(t);
  mkdirSync(join(base, "b-dir"));
  mkdirSync(join(base, "a-dir"));
  writeFileSync(join(base, "file.txt"), "");
  symlinkSync(join(base, "a-dir"), join(base, "c-link"));
  symlinkSync(join(base, "nowhere"), join(base, "d-broken"));
  const home = await json(call("/api/cwd/browse"));
  assert.equal(home.body.path, base, "the home folder when no path is given");
  assert.deepEqual(home.body.directories.map((d: any) => d.name), ["a-dir", "b-dir", "c-link", "project", "state"]);
  const viaLink = await json(call(`/api/cwd/browse?path=${encodeURIComponent(join(base, "c-link"))}`));
  assert.equal(viaLink.body.path, join(base, "a-dir"));
  assert.equal(viaLink.body.parentPath, base);
  assert.equal((await json(call("/api/cwd/browse?path=/"))).body.parentPath, null);
  assert.equal((await call(`/api/cwd/browse?path=${encodeURIComponent(join(base, "none"))}`)).status, 404);

  const made = await json(call("/api/cwd/browse", { path: base, name: " fresh " }));
  assert.deepEqual(made, { status: 200, body: { success: true, path: join(base, "fresh") } });
  assert.equal((await call("/api/cwd/browse", { path: base, name: "fresh" })).status, 409);
  for (const name of ["..", "a/b", "."]) assert.equal((await call("/api/cwd/browse", { path: base, name })).status, 400, name);
  assert.equal((await call("/api/cwd/browse", { path: join(base, "none"), name: "x" })).status, 404);
});

test("the default folder is the day's ~/pi-cwd/YYYYMMDD in local time; home names the home folder", async (t) => {
  const { base, call } = await filesApp(t);
  assert.equal(defaultFolder("/h", new Date(2026, 0, 5, 23, 59)), "/h/pi-cwd/20260105");
  const made = await json(call("/api/default-cwd", {}));
  assert.equal(made.body.cwd, defaultFolder(base));
  assert.ok(existsSync(made.body.cwd));
  assert.deepEqual(await json(call("/api/home")), { status: 200, body: { home: base } });
  assert.equal(expandFolder("~/x", "/h"), "/h/x");
});

test("the file manager answers only a browser on this machine, and only for folders in the scope", async (t) => {
  const { base, root, call } = await filesApp(t);
  const local = await json(call("/api/open-in-explorer"));
  assert.equal(local.body.supported, true);
  const remote = await json(call("/api/open-in-explorer", undefined, "GET", { host: "192.168.1.5:31415" }));
  assert.deepEqual([remote.body.supported, remote.body.reason], [false, "remote"]);
  assert.equal((await call("/api/open-in-explorer", { cwd: root }, "POST", { host: "192.168.1.5:31415" })).status, 403);
  mkdirSync(join(base, "outside"));
  assert.deepEqual(await json(call("/api/open-in-explorer", { cwd: join(base, "outside") })), { status: 403, body: { error: "access-denied" } });
  writeFileSync(join(root, "a.txt"), "");
  assert.deepEqual(await json(call("/api/open-in-explorer", { cwd: join(root, "a.txt") })), { status: 400, body: { error: "not-a-directory" } });
  assert.deepEqual(await json(call("/api/open-in-explorer", {})), { status: 400, body: { error: "cwd-required" } });
});

test("file manager commands: open a folder, reveal an entry without opening it; WSL goes through Explorer", () => {
  assert.deepEqual(fileManagerCommand("darwin", "/p/App.app", true), { command: "open", args: ["-R", "/p/App.app"] });
  assert.deepEqual(fileManagerCommand("darwin", "/p", false), { command: "open", args: ["/p"] });
  assert.deepEqual(fileManagerCommand("linux", "/p/a.txt", true), { command: "xdg-open", args: ["/p"] });
  assert.deepEqual(fileManagerCommand("win32", "C:\\p\\a b.txt", true), { command: "explorer.exe", args: ["/select,", "C:\\p\\a b.txt"] });
  assert.equal(fileManagerCommand("freebsd", "/p", false), null);
  assert.equal(fileManagerPlatform("linux", { WSL_DISTRO_NAME: "Ubuntu" }), "win32");
  assert.equal(fileManagerPlatform("linux", {}), "linux");
  assert.equal(windowsPathForWsl("/mnt/c/dev/x", "Ubuntu"), "C:\\dev\\x");
  assert.equal(windowsPathForWsl("/home/u", "Ubuntu"), "\\\\wsl$\\Ubuntu\\home\\u");
});
