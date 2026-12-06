// What a bridge is told (T8.1/3, T8.1/8): granted patterns expanded on this
// machine (never for a remote process), freed sensitive places by path or pattern,
// and what Settings › Sandbox offers (tool folders, sensitive places).
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SessionProcess } from "@pi2web/server";
import { fakePiTestApp } from "@pi2web/server/testing";
import { createSandboxModule } from "./index.ts";
import { SandboxStore } from "./models/sandbox-store.ts";
import { expandPattern } from "./services/grant-patterns.ts";
import { SandboxService } from "./services/sandbox-service.ts";

function setup(t: { after(fn: () => unknown): void }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p2w-sandbox-grants-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const state = join(root, "state");
  for (const dir of [".nvm/versions/node/v22.1.0/bin", ".nvm/versions/node/v24.0.0/bin", ".cargo/bin", "go", "data/.hidden", "data/a", "data/b", ".ssh"]) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, "data", "c.txt"), "c\n");
  const { call, processes } = fakePiTestApp([createSandboxModule()], { P2W_STATE_DIR: state, HOME: home });
  t.after(() => processes.closeAll());
  const service = new SandboxService(new SandboxStore(state), processes, { home, stateDir: state });
  return { home, state, call, service };
}

const proc = (cwd: string, remote = false) => ({ cwd, remote: remote ? { pcId: "pc" } : undefined }) as unknown as SessionProcess;

test("a pattern grants what matches it on this machine, folders and files, never dot entries unasked", async (t) => {
  const { home } = setup(t);
  assert.deepEqual(await expandPattern(join(home, ".nvm/versions/node/*/bin")), [join(home, ".nvm/versions/node/v22.1.0/bin"), join(home, ".nvm/versions/node/v24.0.0/bin")]);
  assert.deepEqual(await expandPattern(join(home, "data/*")), [join(home, "data/a"), join(home, "data/b"), join(home, "data/c.txt")]);
  assert.deepEqual(await expandPattern(join(home, "data/?")), [join(home, "data/a"), join(home, "data/b")]);
  assert.deepEqual(await expandPattern(join(home, "missing/*")), []);
  assert.deepEqual(await expandPattern("/plain/missing"), ["/plain/missing"], "a plain path is itself; the policy skips a missing one");
});

test("the bridge gets expanded folders and the freed places; a remote process only plain paths", async (t) => {
  const { home, call, service } = setup(t);
  const settings = {
    version: 1,
    folders: [{ path: join(home, ".nvm/versions/node/*/bin"), access: "read" }, { path: join(home, "data"), access: "write" }],
    projects: [],
    writableSensitive: [join(home, ".config/*"), join(home, ".gitconfig"), join(home, ".unknown")],
  };
  assert.equal((await call("/api/sandbox/settings", { settings }, "PUT")).status, 200);
  const grants = await service.grantsFor(proc(join(home, "work")));
  assert.deepEqual(grants.folders, [
    { path: join(home, ".nvm/versions/node/v22.1.0/bin"), access: "read" },
    { path: join(home, ".nvm/versions/node/v24.0.0/bin"), access: "read" },
    { path: join(home, "data"), access: "write" },
  ]);
  assert.deepEqual(new Set(grants.writableSensitive), new Set([join(home, ".gitconfig"), join(home, ".unknown"), join(home, ".config/fish"), join(home, ".config/autostart"), join(home, ".config/systemd"), join(home, ".config/environment.d"), join(home, ".config/git")]));
  assert.deepEqual((await service.grantsFor(proc("/remote/work", true))).folders, [{ path: join(home, "data"), access: "write" }]);
});

test("patterns are checked; GET offers the tool folders found and the sensitive places that exist", async (t) => {
  const { home, call } = setup(t);
  for (const path of [join(home, "**/bin"), "/*/bin"]) {
    assert.equal((await call("/api/sandbox/settings", { settings: { version: 1, folders: [{ path, access: "read" }], projects: [] } }, "PUT")).status, 400, path);
  }
  assert.equal((await call("/api/sandbox/settings", { settings: { version: 1, folders: [], projects: [], writableSensitive: ["relative"] } }, "PUT")).status, 400);
  const body = (await (await call("/api/sandbox/settings")).json()) as any;
  assert.deepEqual(body.suggestions, [join(home, ".nvm"), join(home, ".cargo/bin")]);
  assert.ok(body.sensitive.some((place: any) => place.path === join(home, ".ssh") && place.kind === "readOnly"));
  assert.equal(body.sensitive.some((place: any) => place.path === join(home, ".bashrc")), false, "only the ones that exist");
});
