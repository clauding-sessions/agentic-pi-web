/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Choosing a project folder on the fake pi (from Pi Web's cwd/validate,
// default-cwd, directory-browser and open-in-explorer tests): a validated
// folder becomes browsable, the picker lists and creates folders, and the
// file manager answers only a browser on this machine, only inside the folders.
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { filesModule } from "./index.ts";
import { defaultCwdPath, localDateStamp } from "./project-routes.ts";

type T = { after(fn: () => unknown): void };

function setup(t: T) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "p2w-project-routes-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { call, processes } = fakePiTestApp([filesModule], { HOME: home, PI_CODING_AGENT_DIR: path.join(home, ".pi", "agent"), P2W_STATE_DIR: path.join(home, "state") });
  t.after(() => processes.closeAll());
  const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;
  return { home, call, json };
}

test("the dated default folder: the local date, under ~/pi-cwd, created on request", async (t) => {
  assert.equal(localDateStamp(new Date(2026, 0, 2, 23, 30)), "20260102");
  assert.equal(defaultCwdPath("/home/u", new Date(2026, 11, 1)), "/home/u/pi-cwd/20261201");
  const { home, call, json } = setup(t);
  assert.deepEqual(await json(call("/api/home")), { home });
  const { cwd } = await json(call("/api/default-cwd", {}));
  assert.equal(cwd, path.join(home, "pi-cwd", localDateStamp()));
  assert.ok(fs.statSync(cwd).isDirectory());
});

test("validate: a picked folder becomes browsable and answers its project; a file or nothing is refused", async (t) => {
  const { home, call, json } = setup(t);
  const project = path.join(home, "work", "app");
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  fs.writeFileSync(path.join(project, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(path.join(home, "file.txt"), "x");
  assert.equal((await call(`/api/files/${project.slice(1)}?type=list`)).status, 403, "not browsable before");

  assert.deepEqual(await json(call("/api/cwd/validate", { cwd: "~/work/app/" })), { success: true, cwd: project, projectRoot: project, projectKey: project });
  assert.equal((await call(`/api/files/${project.slice(1)}?type=list`)).status, 200, "browsable once chosen");

  const missing = await call("/api/cwd/validate", { cwd: "~/nope" });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json() as any).error, "Directory does not exist: ~/nope");
  assert.equal((await call("/api/cwd/validate", { cwd: path.join(home, "file.txt") })).status, 400);
  assert.equal((await call("/api/cwd/validate", { cwd: "  " })).status, 400);
});

test("browse: folders and links to folders, never files; the parent; one new child", async (t) => {
  const { home, call, json } = setup(t);
  fs.mkdirSync(path.join(home, "b-project"));
  fs.mkdirSync(path.join(home, "a-project"));
  fs.writeFileSync(path.join(home, "notes.txt"), "x");
  fs.symlinkSync(path.join(home, "b-project"), path.join(home, "c-link"));
  fs.symlinkSync(path.join(home, "missing"), path.join(home, "dangling"));
  const listing = await json(call("/api/cwd/browse"));
  assert.equal(listing.path, home);
  assert.equal(listing.parentPath, path.dirname(home));
  assert.deepEqual(listing.directories.map((d: any) => d.name).filter((n: string) => !n.startsWith(".")), ["a-project", "b-project", "c-link"]);
  assert.equal((await json(call(`/api/cwd/browse?path=${encodeURIComponent("~/a-project")}`))).path, path.join(home, "a-project"));
  assert.equal((await call(`/api/cwd/browse?path=${encodeURIComponent(path.join(home, "nope"))}`)).status, 404);
  assert.equal((await call(`/api/cwd/browse?path=${encodeURIComponent(path.join(home, "notes.txt"))}`)).status, 400);

  assert.deepEqual(await json(call("/api/cwd/browse", { path: home, name: "fresh" })), { success: true, path: path.join(home, "fresh") });
  assert.equal((await call("/api/cwd/browse", { path: home, name: "fresh" })).status, 409);
  for (const name of ["..", "a/b", "a\\b"]) assert.equal((await call("/api/cwd/browse", { path: home, name })).status, 400, name);
  assert.equal((await call("/api/cwd/browse", { path: path.join(home, "nope"), name: "x" })).status, 404);
});

test("open-in-explorer: only for this machine, only inside the folders, before looking at the path", async (t) => {
  const { home, call, json } = setup(t);
  const local = await json(call("/api/open-in-explorer", undefined, "GET", { host: "localhost:31415" }));
  assert.equal(local.supported, true);
  const remote = await json(call("/api/open-in-explorer", undefined, "GET", { host: "192.168.1.20:31415" }));
  assert.deepEqual({ supported: remote.supported, reason: remote.reason }, { supported: false, reason: "remote" });
  assert.equal((await call("/api/open-in-explorer", { cwd: home }, "POST", { host: "192.168.1.20" })).status, 403);
  // Outside the folders: refused whether or not the path exists.
  for (const target of [home, path.join(home, "missing")]) {
    const res = await call("/api/open-in-explorer", { cwd: target });
    assert.equal(res.status, 403, target);
    assert.equal((await res.json() as any).error, "access-denied");
  }
  assert.equal((await call("/api/open-in-explorer", { reveal: path.join(home, "missing") })).status, 403);
  assert.equal((await call("/api/open-in-explorer", {})).status, 400);
  assert.equal((await call("/api/open-in-explorer", { cwd: "relative" })).status, 400);
});
