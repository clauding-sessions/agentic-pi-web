// Settings › Permissions' route and the server's answer to a bridge: the file
// (0600, defaults while missing, everything asked while unreadable), refusals,
// and a call allowed for the session only with the token of its dialog,
// whose dialog is closed on every page when pi closed it alone.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ProcessManager, SessionProcess } from "@pi2web/server";
import { fakePiTestApp } from "@pi2web/server/testing";
import { PermissionGate } from "./services/permission-gate.ts";
import { createPermissionsModule } from "./index.ts";
import { DEFAULT_SETTINGS, PermissionStore } from "@pi2web/permissions";

function setup(t: { after(fn: () => unknown): void }) {
  const state = mkdtempSync(join(tmpdir(), "p2w-permissions-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const { call, processes } = fakePiTestApp([createPermissionsModule()], { P2W_STATE_DIR: state });
  t.after(() => processes.closeAll());
  return { state, call };
}

test("the route shows the defaults until saved, writes 0600 and refuses bad rules", async (t) => {
  const { state, call } = setup(t);
  const first = (await (await call("/api/tool-permissions")).json()) as any;
  assert.deepEqual(first.settings, DEFAULT_SETTINGS);
  const settings = { version: 1, enabled: true, defaultAction: "ask", rules: [{ tool: "bash", pattern: "rm -rf*", action: "deny" }] };
  const saved = await call("/api/tool-permissions", { settings }, "PUT");
  assert.equal(saved.status, 200);
  assert.deepEqual(((await saved.json()) as any).settings, settings);
  assert.equal(statSync(join(state, "tool-permissions.json")).mode & 0o777, 0o600);
  for (const bad of [{ ...settings, defaultAction: "deny" }, { ...settings, rules: [{ tool: "mcp__x", pattern: "y", action: "ask" }] }, { ...settings, version: 2 }]) {
    const refused = await call("/api/tool-permissions", { settings: bad }, "PUT");
    assert.equal(refused.status, 400);
    assert.equal(typeof ((await refused.json()) as any).error, "string");
  }
});

test("an unreadable file asks about everything and says so", async (t) => {
  const { state, call } = setup(t);
  writeFileSync(join(state, "tool-permissions.json"), "{ not json");
  const body = (await (await call("/api/tool-permissions")).json()) as any;
  assert.equal(body.unreadable, true);
  assert.deepEqual(body.settings, { version: 1, enabled: true, defaultAction: "ask", rules: [] });
});

test("the gate answers allow, deny or ask; only the dialog's token settles it, closing a dialog pi left open", async (t) => {
  const state = mkdtempSync(join(tmpdir(), "p2w-gate-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const store = new PermissionStore(state);
  await store.write({ version: 1, enabled: true, defaultAction: "allow", rules: [{ tool: "bash", pattern: "rm -*r*", action: "ask" }, { tool: "read", pattern: ".env", action: "deny" }] });
  const dismissed: string[] = [];
  const processes = { dismissUi: (_proc: unknown, id: string) => dismissed.push(id) } as unknown as ProcessManager;
  const gate = new PermissionGate(store, processes, "/home/u");
  const proc = { sessionId: "s1", cwd: "/work" } as SessionProcess;
  const other = { sessionId: "s2", cwd: "/work" } as SessionProcess;
  assert.deepEqual(await gate.check(proc, { toolCallId: "c1", toolName: "bash", command: "ls" }), { action: "allow" });
  const denied = (await gate.check(proc, { toolCallId: "c2", toolName: "read", path: ".env" })) as any;
  assert.equal(denied.action, "deny");
  assert.match(denied.reason, /permission rule blocks this call \(read "\.env"\)/);
  const asked = (await gate.check(proc, { toolCallId: "c3", toolName: "bash", command: "rm -rf build\u001b[2J" })) as any;
  assert.equal(asked.action, "ask");
  assert.equal(asked.title, "Allow bash?\n\nrm -rf build\\x1b[2J");
  gate.dialogOpened(proc, { type: "extension_ui_request", id: "other-extension", method: "select", title: "Pick one" });
  gate.dialogOpened(proc, { type: "extension_ui_request", id: "d1", method: "select", title: asked.title });
  assert.throws(() => gate.settled(other, { token: asked.token, remember: true }), /No such permission dialog/);
  assert.throws(() => gate.settled(proc, { token: "0".repeat(32), remember: true }), /No such permission dialog/);
  gate.settled(proc, { token: asked.token, remember: true });
  assert.deepEqual(dismissed, ["d1"]);
  assert.throws(() => gate.settled(proc, { token: asked.token, remember: true }), /No such permission dialog/, "once");
  assert.deepEqual(await gate.check(proc, { toolCallId: "c4", toolName: "bash", command: "rm -rf build\u001b[2J" }), { action: "allow" });
  const next = (await gate.check(proc, { toolCallId: "c5", toolName: "bash", command: "rm -rf other" })) as any;
  assert.equal(next.action, "ask");
  gate.settled(proc, { token: next.token, remember: false });
  assert.equal(((await gate.check(proc, { toolCallId: "c6", toolName: "bash", command: "rm -rf other" })) as any).action, "ask");
  assert.equal(((await gate.check(other, { toolCallId: "c7", toolName: "bash", command: "rm -rf build\u001b[2J" })) as any).action, "ask");
  await assert.rejects(gate.check(proc, { toolName: "bash" }), /could not be checked/);
});
