/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Picking a project folder, and the file manager. Ported from Pi Web's
// cwd/validate route, directory-browser, default-cwd, open-in-explorer route
// and open-in-file-manager tests.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { localDateStamp } from "./cwd-routes.ts";
import { fileManagerCommand, fileManagerPlatform, windowsPathForWsl } from "./explorer.ts";
import { filesUrl, fixture } from "./test-support.ts";

const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;

test("validate: a folder the user picks becomes browsable and answers with its project", async (t) => {
  const f = fixture(t);
  const picked = join(f.home, "picked");
  mkdirSync(picked);
  writeFileSync(join(picked, "x.txt"), "x");
  assert.equal((await f.call(filesUrl(picked))).status, 403, "not before it is picked");
  assert.deepEqual(await json(f.call("/api/cwd/validate", { cwd: `${picked}  ` })), { success: true, cwd: picked, projectRoot: picked, projectKey: picked });
  assert.equal((await f.call(filesUrl(picked))).status, 200);
  assert.equal((await json(f.call("/api/cwd/validate", { cwd: "~/picked" }))).cwd, picked);

  for (const [cwd, error] of [
    ["", "Invalid field: cwd"],
    ["relative/dir", "Path must be absolute"],
    [join(f.home, "missing"), `Directory does not exist: ${join(f.home, "missing")}`],
    [join(picked, "x.txt"), `Path is not a directory: ${join(picked, "x.txt")}`],
  ]) {
    const res = await f.call("/api/cwd/validate", { cwd });
    assert.equal(res.status, 400, cwd);
    assert.equal((await res.json() as any).error, error);
  }
});

test("browse: subfolders by real path, links to folders included, from home by default", async (t) => {
  const f = fixture(t);
  mkdirSync(join(f.home, "b-dir"));
  writeFileSync(join(f.home, "file.txt"), "");
  symlinkSync(join(f.home, "b-dir"), join(f.home, "a-link"));
  symlinkSync(join(f.home, "nowhere"), join(f.home, "broken"));
  const listed = await json(f.call("/api/cwd/browse"));
  assert.equal(listed.path, f.home);
  const names = listed.directories.map((d: any) => d.name);
  assert.ok(names.includes("a-link") && names.includes("b-dir") && names.includes("project"));
  assert.ok(!names.includes("file.txt") && !names.includes("broken"));
  const linked = await json(f.call(`/api/cwd/browse?path=${encodeURIComponent(join(f.home, "a-link"))}`));
  assert.equal(linked.path, join(f.home, "b-dir"), "the real path");
  assert.equal(linked.parentPath, f.home);
  assert.equal((await json(f.call("/api/cwd/browse?path=/"))).parentPath, null);
  assert.equal((await f.call(`/api/cwd/browse?path=${encodeURIComponent(join(f.home, "missing"))}`)).status, 404);
  assert.equal((await f.call(`/api/cwd/browse?path=${encodeURIComponent(join(f.home, "file.txt"))}`)).status, 400);
});

test("browse: a new folder in the one browsed", async (t) => {
  const f = fixture(t);
  const made = await json(f.call("/api/cwd/browse", { path: f.home, name: " fresh " }));
  assert.deepEqual(made, { success: true, path: join(f.home, "fresh") });
  assert.equal((await f.call("/api/cwd/browse", { path: f.home, name: "fresh" })).status, 409);
  for (const name of ["a/b", "..", "."]) assert.equal((await f.call("/api/cwd/browse", { path: f.home, name })).status, 400, name);
  assert.equal((await f.call("/api/cwd/browse", { path: join(f.home, "missing"), name: "x" })).status, 404);
  const locked = join(f.home, "locked");
  mkdirSync(locked, { mode: 0o500 });
  // root writes anyway.
  if (process.getuid?.() !== 0) assert.equal((await f.call("/api/cwd/browse", { path: locked, name: "x" })).status, 403);
  chmodSync(locked, 0o700);
});

test("default folder and home", async (t) => {
  const f = fixture(t);
  const { cwd } = await json(f.call("/api/default-cwd", {}));
  assert.equal(cwd, join(f.home, "pi-cwd", localDateStamp()));
  assert.equal(existsSync(cwd), true);
  assert.deepEqual(await json(f.call("/api/home")), { home: f.home });
  assert.equal(localDateStamp(new Date(2026, 0, 5)), "20260105");
});

test("open in file manager: only for a browser on this machine, only allowed folders", async (t) => {
  const f = fixture(t);
  // A fake file manager that writes down what it was asked.
  const bin = join(f.home, "bin");
  mkdirSync(bin);
  const log = join(f.home, "opened.txt");
  for (const name of ["xdg-open", "open"]) writeFileSync(join(bin, name), `#!/bin/sh\necho "$@" >> ${log}\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => {
    process.env.PATH = path;
  });
  writeFileSync(join(f.project, "a.txt"), "a");

  const local = await json(f.call("/api/open-in-explorer"));
  assert.equal(local.supported, true);
  const remote = await json(f.call("/api/open-in-explorer", undefined, "GET", { host: "192.168.1.5" }));
  assert.deepEqual({ supported: remote.supported, reason: remote.reason }, { supported: false, reason: "remote" });
  assert.equal((await f.call("/api/open-in-explorer", { cwd: f.project }, "POST", { host: "192.168.1.5" })).status, 403);

  assert.deepEqual(await json(f.call("/api/open-in-explorer", { cwd: f.project })), { opened: true });
  assert.deepEqual(await json(f.call("/api/open-in-explorer", { reveal: join(f.project, "a.txt") })), { opened: true });
  assert.equal((await f.call("/api/open-in-explorer", { cwd: join(f.project, "a.txt") })).status, 400);
  assert.equal((await f.call("/api/open-in-explorer", { cwd: f.outside })).status, 403);
  assert.equal((await f.call("/api/open-in-explorer", {})).status, 400);
  for (let i = 0; i < 50 && !existsSync(log); i++) await new Promise((r) => setTimeout(r, 20));
  for (let i = 0; i < 50 && readFileSync(log, "utf8").trim().split("\n").length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  const opened = readFileSync(log, "utf8").trim().split("\n");
  assert.deepEqual(opened, process.platform === "darwin" ? [f.project, `-R ${join(f.project, "a.txt")}`] : [f.project, f.project]);
});

test("file manager commands per platform, and WSL's Windows paths", () => {
  assert.deepEqual(fileManagerCommand("darwin", "/a/b.app", true), { command: "open", args: ["-R", "/a/b.app"] });
  assert.deepEqual(fileManagerCommand("linux", "/a/b.txt", true), { command: "xdg-open", args: ["/a"] });
  assert.deepEqual(fileManagerCommand("linux", "/a", false), { command: "xdg-open", args: ["/a"] });
  assert.equal(fileManagerCommand("aix", "/a", false), null);
  assert.equal(fileManagerPlatform("linux", { WSL_DISTRO_NAME: "Ubuntu" }), "win32");
  assert.equal(fileManagerPlatform("linux", {}), "linux");
  assert.equal(windowsPathForWsl("/mnt/c/dev/x", "Ubuntu"), "C:\\dev\\x");
  assert.equal(windowsPathForWsl("/home/u", "Ubuntu"), "\\\\wsl$\\Ubuntu\\home\\u");
});
