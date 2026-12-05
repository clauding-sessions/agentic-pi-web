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
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRemoteModule, remoteModule } from "@pi2web/module-remote";
import { startMockLlm, writeMockAgentDir } from "@pi2web/pi-rpc/testing";
import { RunnerIdentity, pairRunner } from "@pi2web/remote-tls";
import { DEFAULT_SETTINGS, Runner, writeSettings } from "@pi2web/runner";
import { realPiTestApp, skipWithoutPi as skip, systemPi } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

const require = createRequire(import.meta.url);
const ASK_EXTENSION = require.resolve("@pi2web/pi-rpc/testing").replace(/index\.ts$/, "ask-extension.ts");
const quiet = { info() {}, warn() {} };
const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function until<T>(read: () => T | Promise<T>, what: string, ms = 30_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A page's event stream, read in the background. */
async function events(call: (path: string) => Response | Promise<Response>, sessionId: string) {
  const res = await call(`/api/agent/${sessionId}/events`);
  assert.equal(res.status, 200);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const seen: any[] = [];
  let buffer = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const data = buffer.slice(0, end).split("\n").find((line) => line.startsWith("data: "))?.slice(6);
        buffer = buffer.slice(end + 2);
        if (data) seen.push(JSON.parse(data));
      }
    }
  })();
  return { seen, close: () => reader.cancel() };
}

test("real pi on a remote PC: led like a local session, extension dialog included", { skip, timeout: 180_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "p2w-remote-ui-"));
  const llm = await startMockLlm();
  const home = join(root, "home");
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
  // The remote PC: its own pi home with the dialog extension, and one allowed folder holding a Git repository.
  const pcAgent = join(root, "pc", "agent");
  writeMockAgentDir(pcAgent, llm.baseUrl);
  mkdirSync(join(pcAgent, "extensions"));
  copyFileSync(ASK_EXTENSION, join(pcAgent, "extensions", "ask.ts"));
  const project = join(root, "pc", "project");
  mkdirSync(project);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: project, stdio: "ignore" });
  writeFileSync(join(project, "README.md"), "# Remote\n");
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  writeFileSync(join(project, "README.md"), "# Remote PC\n");

  const remote = createRemoteModule();
  const modules = [remote, ...MODULES.filter((m) => m !== remoteModule)];
  const { call, processes } = realPiTestApp(t, modules, home, join(home, "agent"));
  const pc: { runner?: Runner } = {};
  t.after(async () => {
    await pc.runner?.close();
    await remote.close?.();
    await llm.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  // Pairing through Settings › Remote.
  assert.equal((await call("/api/remote/settings", { enabled: true, host: "127.0.0.1", port: 0, pairingPort: 0 }, "PUT")).status, 200);
  const invitation = await json(call("/api/remote/invitations", { minutes: 5 }));
  const runnerDir = join(root, "pc", "runner");
  const paired = pairRunner(new RunnerIdentity(runnerDir), { invitation: invitation.invitation, name: "Build box", software: "0.0.0-test", onVerification: () => undefined });
  await until(async () => (await json(call("/api/remote"))).invitations.find((i: any) => i.id === invitation.id)?.pending, "the pairing request");
  await json(call(`/api/remote/invitations/${invitation.id}/confirm`, {}));
  const { deviceId } = await paired;
  writeSettings(runnerDir, { ...DEFAULT_SETTINGS, folders: [project] });
  const runner = (pc.runner = new Runner({
    dir: runnerDir,
    software: "0.0.0-test",
    piPath: systemPi as string,
    piVersion: "1.7.0",
    env: { PATH: process.env.PATH, HOME: join(root, "pc"), PI_CODING_AGENT_DIR: pcAgent, PI_OFFLINE: "1" },
    log: quiet,
    backoff: { baseMs: 50, capMs: 200 },
  }));
  runner.start();
  const device = await until(async () => (await json(call("/api/remote"))).devices.find((d: any) => d.id === deviceId && d.online && d.runner), "the runner");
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
  assert.equal((await call("/api/remote/settings", { enabled: false, host: "127.0.0.1", port: 0, pairingPort: 0 }, "PUT")).status, 200);
  await until(async () => (await json(call("/api/agent/running"))).remoteDisconnectedSessionIds.includes(sessionId), "the disconnected state");
  assert.ok(processes.get(sessionId), "the session stays open here");
});
