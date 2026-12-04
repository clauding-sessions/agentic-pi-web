// Settings › Sandbox's folder list: the file (0600, nothing granted while
// missing or unreadable), refusals, and which folders a project gets.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { createSandboxModule } from "./index.ts";
import { foldersFor, NO_FOLDERS } from "./store.ts";

function setup(t: { after(fn: () => unknown): void }) {
  const state = mkdtempSync(join(tmpdir(), "p2w-sandbox-folders-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const { call, processes } = fakePiTestApp([createSandboxModule()], { P2W_STATE_DIR: state });
  t.after(() => processes.closeAll());
  return { state, call };
}

test("the route grants nothing until saved, writes 0600 and refuses paths it could not bind safely", async (t) => {
  const { state, call } = setup(t);
  assert.deepEqual(((await (await call("/api/sandbox/folders")).json()) as any).settings, NO_FOLDERS);
  const settings = { version: 1, folders: [{ path: "/data/shared", access: "write" }, { path: "/opt/docs", access: "read", project: "/work/app" }] };
  const saved = await call("/api/sandbox/folders", { settings }, "PUT");
  assert.equal(saved.status, 200);
  assert.deepEqual(((await saved.json()) as any).settings, settings);
  assert.equal(statSync(join(state, "sandbox-folders.json")).mode & 0o777, 0o600);
  const folder = (path: string, access = "read") => ({ version: 1, folders: [{ path, access }] });
  const bad = [
    folder("relative/dir"),
    folder("/"),
    folder("/data/../etc"),
    folder("/data/"),
    folder("/data\nx"),
    folder("/data", "all"),
    { version: 1, folders: Array.from({ length: 101 }, (_, i) => ({ path: `/d${i}`, access: "read" })) },
    { version: 2, folders: [] },
  ];
  for (const settings of bad) {
    const refused = await call("/api/sandbox/folders", { settings }, "PUT");
    assert.equal(refused.status, 400, JSON.stringify(settings));
  }
});

test("an unreadable file grants nothing and says so", async (t) => {
  const { state, call } = setup(t);
  writeFileSync(join(state, "sandbox-folders.json"), "{ not json");
  const body = (await (await call("/api/sandbox/folders")).json()) as any;
  assert.equal(body.unreadable, true);
  assert.deepEqual(body.settings, NO_FOLDERS);
});

test("a project gets the folders for every project and its own, below it too", () => {
  const settings = {
    version: 1 as const,
    folders: [
      { path: "/data/shared", access: "write" as const },
      { path: "/opt/docs", access: "read" as const, project: "/work/app" },
      { path: "/opt/other", access: "read" as const, project: "/work/app2" },
    ],
  };
  assert.deepEqual(foldersFor(settings, "/work/app/sub"), [
    { path: "/data/shared", access: "write" },
    { path: "/opt/docs", access: "read" },
  ]);
  assert.deepEqual(foldersFor(settings, "/work/other"), [{ path: "/data/shared", access: "write" }]);
});
