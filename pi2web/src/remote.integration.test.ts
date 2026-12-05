/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// T12.4 acceptance: a session on a paired remote PC is led through the same
// routes as a local one. The orchestrator is the whole app (every module,
// pairing through Settings › Remote); the remote PC is a runner with the
// real system pi, the mock model and an extension that opens a dialog. The
// session starts in the PC's folder, streams its events, asks the dialog and
// takes the answer, shows up in the list and as a transcript; the PC's file
// tree and Git are read; local paths still reach the local routes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { skipWithoutPi as skip } from "@pi2web/server/testing";
import { events, json, remotePcApp, until } from "./remote.test-support.ts";

const require = createRequire(import.meta.url);
const ASK_EXTENSION = require.resolve("@pi2web/pi-rpc/testing").replace(/index\.ts$/, "ask-extension.ts");

test("real pi on a remote PC: led like a local session, extension dialog included", { skip, timeout: 180_000 }, async (t) => {
  // The remote PC: its own pi home with the dialog extension, and one allowed folder holding a Git repository.
  const { call, processes, deviceId, project, home, cut } = await remotePcApp(t, {
    beforeRunner: ({ project, pcAgent }) => {
      mkdirSync(join(pcAgent, "extensions"));
      copyFileSync(ASK_EXTENSION, join(pcAgent, "extensions", "ask.ts"));
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: project, stdio: "ignore" });
      writeFileSync(join(project, "README.md"), "# Remote\n");
      git("init", "-q");
      git("add", ".");
      git("commit", "-q", "-m", "init");
      writeFileSync(join(project, "README.md"), "# Remote PC\n");
    },
  });
  const device = (await json(call("/api/remote"))).devices.find((d: any) => d.id === deviceId);
  assert.deepEqual(device.runner.folders, [project]);
  assert.equal(device.runner.rights.approvals, true);

  // The folder picker and a new session in the PC's folder.
  const cwd = `/@remote/${deviceId}${project}`;
  const validated = await json(call("/api/cwd/validate", { cwd }));
  assert.equal(validated.cwd, cwd);
  assert.equal((await call("/api/cwd/validate", { cwd: `/@remote/${deviceId}/etc` })).status, 400);
  const { sessionId } = await json(call("/api/agent/new", { cwd, type: "ensure_session" }));
  assert.ok(sessionId.startsWith(`remote.${deviceId}.`), sessionId);
  const stream = await events(call, sessionId);
  t.after(() => stream.close());

  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "Hello" });
  await until(() => stream.seen.some((e) => e.type === "agent_end"), "the reply");
  assert.ok(stream.seen.some((e) => e.type === "message_update"));

  // The extension's dialog: asked on the PC, answered here.
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "/p2w-ask" });
  const dialog = await until(() => stream.seen.find((e) => e.type === "extension_ui_request" && e.method === "select"), "the dialog");
  assert.equal(dialog.title, "Pick one");
  assert.ok(processes.get(sessionId)?.dialogs.has(dialog.id));
  assert.deepEqual((await json(call("/api/agent/running"))).awaitingInputSessionIds, [sessionId]);
  await call(`/api/agent/${sessionId}`, { type: "extension_ui_response", id: dialog.id, value: "Beta" });
  await until(() => stream.seen.find((e) => e.type === "extension_ui_request" && e.method === "notify" && e.message === "picked Beta"), "the answer's notification");

  // The list (the PC's own list, by device) and the transcript.
  const row = await until(async () => (await json(call("/api/sessions?force=1"))).sessions.find((s: any) => s.id === sessionId && s.messageCount > 0), "the session row");
  assert.equal(row.cwd, cwd);
  assert.deepEqual(row.remote, { deviceId, deviceName: "Build box", online: true });
  const detail = await json(call(`/api/sessions/${sessionId}`));
  assert.ok(detail.context.messages.some((m: any) => m.role === "user" && JSON.stringify(m.content).includes("Hello")));
  assert.ok(detail.context.messages.some((m: any) => m.role === "assistant"));
  // Settings that belong to the PC are not changed from here.
  assert.equal((await call(`/api/agent/${sessionId}`, { type: "set_sandbox", enabled: false, network: false })).status, 409);

  // The PC's file tree, a file and Git; writing is refused.
  const files = `/api/files${cwd}`;
  const listed = await json(call(`${files}?type=list`));
  assert.ok(listed.entries.some((e: any) => e.name === "README.md"));
  assert.equal((await json(call(`${files}/README.md?type=read`))).content, "# Remote PC\n");
  assert.equal((await call(`${files}/new?type=mkdir`, {})).status, 409);
  assert.equal((await call(`/api/files/@remote/${deviceId}/etc?type=list`)).status, 403);
  const status = await json(call(`/api/git/status?cwd=${encodeURIComponent(cwd)}`));
  assert.ok(status.files.some((f: any) => f.filePath === `${cwd}/README.md`), JSON.stringify(status));
  const diff = await json(call(`/api/git/diff?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(`${cwd}/README.md`)}`));
  assert.match(diff.patch ?? "", /\+# Remote PC/);

  // Local paths still reach the local routes.
  mkdirSync(join(home, "local"));
  assert.equal((await json(call("/api/cwd/validate", { cwd: join(home, "local") }))).success, true);
  assert.equal((await call(`/api/files${join(home, "local")}?type=list`)).status, 200);

  assert.equal((await call(`/api/sessions/${sessionId}`, undefined, "DELETE")).status, 409);
  // Closed here, renamed and resumed: pi on the PC does both.
  await processes.close(sessionId);
  assert.equal((await call(`/api/sessions/${sessionId}`, { name: "On the PC" }, "PATCH")).status, 200);
  assert.equal(processes.get(sessionId), undefined, "closed again after the rename");
  await until(async () => (await json(call("/api/sessions"))).sessions.find((s: any) => s.id === sessionId && s.name === "On the PC"), "the new name");
  const resumed = await events(call, sessionId);
  t.after(() => resumed.close());
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "Again" });
  await until(() => resumed.seen.some((e) => e.type === "agent_end"), "the resumed reply");
  assert.equal((await json(call(`/api/sessions/${sessionId}`))).context.messages.filter((m: any) => m.role === "user").length, 2);

  // The PC out of reach: the session is shown as disconnected, pi there works on.
  await cut();
  await until(async () => (await json(call("/api/agent/running"))).remoteDisconnectedSessionIds.includes(sessionId), "the disconnected state");
  assert.ok(processes.get(sessionId), "the session stays open here");
});
