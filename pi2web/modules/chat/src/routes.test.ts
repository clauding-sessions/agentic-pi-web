import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RpcClient, type RpcClientOptions } from "@pi2web/pi-rpc";
import { FAKE_PI } from "@pi2web/pi-rpc/testing";
import { AuthThrottle, Authenticator, ProcessManager, createApp, loadConfig, type ServerContext } from "@pi2web/server";
import { chatModule } from "./index.ts";

function setup(env: Record<string, string> = {}, piPath = "/usr/bin/pi") {
  const log = { info() {}, warn() {}, error() {} };
  const processes = new ProcessManager({
    piPath,
    env: { PATH: process.env.PATH },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log,
    shutdownGraceMs: 500,
    createClient: (o: RpcClientOptions) => new RpcClient({ ...o, command: process.execPath, args: [FAKE_PI, ...o.args] }),
  });
  const ctx: ServerContext = {
    config: loadConfig({ HOME: "/home/u", P2W_AUTH: "none", ...env }),
    auth: new Authenticator(undefined, randomBytes(32)),
    throttle: new AuthThrottle(),
    log,
    pi: { ok: true, path: "/usr/bin/pi", version: "1.7.0" },
    processes,
    version: "test",
  };
  const app = createApp(ctx, [chatModule]);
  const call = (path: string, body?: unknown) =>
    app.request(`http://127.0.0.1${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { host: "127.0.0.1", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { call, processes };
}

test("new session, a forwarded command and its state", async (t) => {
  const { call, processes } = setup();
  t.after(() => processes.closeAll());
  const res = await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" });
  assert.equal(res.status, 200);
  const created = (await res.json()) as { sessionId: string; success: boolean };
  assert.match(created.sessionId, /^[0-9a-f-]{36}$/);
  const prompt = await call(`/api/agent/${created.sessionId}`, { type: "prompt", message: "hi" });
  assert.deepEqual(await prompt.json(), { success: true, data: { disposition: "started" } });
  const state = (await (await call(`/api/agent/${created.sessionId}?systemPrompt=0`)).json()) as {
    running: boolean;
    state: Record<string, unknown>;
  };
  assert.equal(state.running, true);
  // What Pi Web's state carried besides pi's.
  assert.deepEqual(state.state.extensionStatuses, []);
  assert.deepEqual(state.state.extensionWidgets, []);
  const lease = (await (await call(`/api/agent/${created.sessionId}/lease`, {})).json()) as { success: boolean };
  assert.equal(lease.success, true);
});

test("refuses unknown folders, unknown sessions and unsupported commands", async (t) => {
  const { call, processes } = setup();
  t.after(() => processes.closeAll());
  const missing = await call("/api/agent/new", { cwd: "/nonexistent/folder", type: "prompt", message: "x" });
  assert.equal(missing.status, 400);
  assert.deepEqual(await missing.json(), { error: "Folder not found", cwdMissing: true, code: "prompt_rejected", accepted: false });
  assert.equal((await call("/api/agent/new", { cwd: "relative", type: "ensure_session" })).status, 400);
  assert.equal((await call("/api/agent/nope", { type: "get_state" })).status, 404);
  assert.equal((await call("/api/agent/bad%20id", { type: "get_state" })).status, 400);
  assert.deepEqual(await (await call("/api/agent/nope")).json(), { running: false });
  const { sessionId } = (await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string };
  for (const type of ["switch_session", "new_session", "export_html", "anything"]) {
    assert.equal((await call(`/api/agent/${sessionId}`, { type })).status, 400, type);
  }
});

test("pi's refusal reaches the user with the prompt_rejected code", async (t) => {
  const { call, processes } = setup();
  t.after(() => processes.closeAll());
  const { sessionId } = (await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string };
  // The fake pi rejects get_session_stats as an unknown command.
  const res = await call(`/api/agent/${sessionId}`, { type: "get_session_stats" });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "Unknown command: get_session_stats" });
});

test("events stream pi's events and dialogs, and dialogs are answered by POST", async (t) => {
  const { call, processes } = setup();
  t.after(() => processes.closeAll());
  const { sessionId } = (await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string };
  const stream = await call(`/api/agent/${sessionId}/events`);
  const reader = stream.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const next = async (pattern: RegExp) => {
    while (!pattern.test(text)) text += decoder.decode((await reader.read()).value);
  };
  const proc = processes.get(sessionId)!;
  const asked = proc.client.request({ type: "ask" });
  await next(/"extension_ui_request"/);
  const id = /"id":"([^"]+)","method":"select"/.exec(text)?.[1];
  assert.ok(id);
  const answer = await call(`/api/agent/${sessionId}`, { type: "extension_ui_response", id, value: "B" });
  assert.equal(answer.status, 200);
  assert.equal(((await asked) as { value: string }).value, "B");
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "hi" });
  await next(/"agent_settled"/);
  assert.ok(text.includes(`"delta":"a${"\u2028"}b"`), "U+2028 survives the stream");
  await reader.cancel();
});

/** A session directory with one session file of id `old`. */
function sessionDir(t: { after(fn: () => unknown): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "p2w-sessions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "--tmp--"));
  const header = { type: "session", version: 3, id: "old", timestamp: "2026-01-01T00:00:00Z", cwd: tmpdir() };
  writeFileSync(join(dir, "--tmp--", "2026-01-01T00-00-00-000Z_old.jsonl"), `${JSON.stringify(header)}\n`);
  return dir;
}

async function readEvents(res: Response, until: (events: { type: string }[]) => boolean) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const events = () => [...text.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!) as { type: string });
  while (!until(events())) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  await reader.cancel();
  return events();
}

test("the stream of a session pi is not running starts it from its file", async (t) => {
  const dir = sessionDir(t);
  const { call, processes } = setup({ PI_CODING_AGENT_SESSION_DIR: dir });
  t.after(() => processes.closeAll());
  assert.deepEqual(await (await call("/api/sessions/old/state")).json(), { running: false });
  assert.equal((await call("/api/sessions/missing/state")).status, 404);
  assert.equal((await call("/api/agent/missing/events")).status, 404);

  const events = await readEvents(await call("/api/agent/old/events"), (e) => e.length > 0);
  assert.deepEqual(events[0], { type: "connected", sessionId: "old", isStreaming: false, pendingExtensionUiIds: [] });
  assert.ok(processes.get("old"), "pi runs the session now");
  const state = (await (await call("/api/sessions/old/state")).json()) as { running: boolean };
  assert.equal(state.running, true);
});

test("a prompt to a stopped session starts it; one to an unknown session is rejected as a prompt", async (t) => {
  const dir = sessionDir(t);
  const { call, processes } = setup({ PI_CODING_AGENT_SESSION_DIR: dir });
  t.after(() => processes.closeAll());
  const res = await call("/api/agent/old", { type: "prompt", message: "hi" });
  assert.deepEqual(await res.json(), { success: true, data: { disposition: "started" } });
  const missing = await call("/api/agent/missing", { type: "prompt", message: "hi" });
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Session not found", code: "prompt_rejected", accepted: false });
});

test("a session whose pi cannot start streams startup_error", async (t) => {
  const dir = sessionDir(t);
  const { call, processes } = setup({ PI_CODING_AGENT_SESSION_DIR: dir }, "");
  t.after(() => processes.closeAll());
  const events = await readEvents(await call("/api/agent/old/events"), (e) => e.length > 0);
  assert.equal(events[0]?.type, "startup_error");
  assert.match((events[0] as { errorMessage?: string }).errorMessage ?? "", /pi is not available/);
});

test("running lists busy sessions and those waiting for an answer", async (t) => {
  const { call, processes } = setup();
  t.after(() => processes.closeAll());
  const { sessionId } = (await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string };
  const idle = (await (await call("/api/agent/running")).json()) as Record<string, unknown>;
  assert.deepEqual(idle.runningSessionIds, []);
  assert.equal(typeof idle.serverNow, "number");
  assert.equal(typeof idle.sessionListVersion, "number");
  const proc = processes.get(sessionId)!;
  await proc.client.request({ type: "hold" });
  void proc.client.request({ type: "ask" }).catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  const busy = (await (await call("/api/agent/running")).json()) as Record<string, unknown>;
  assert.deepEqual(busy.runningSessionIds, [sessionId]);
  assert.deepEqual(busy.awaitingInputSessionIds, [sessionId]);
});

test("the control process is no session", async (t) => {
  const { call, processes } = setup();
  t.after(() => processes.closeAll());
  await processes.control();
  assert.deepEqual(await (await call("/api/agent/control")).json(), { running: false });
  assert.equal((await call("/api/agent/control", { type: "get_state" })).status, 404);
});

test("reload starts a new pi for the session, never during a run", async (t) => {
  const { call, processes } = setup();
  t.after(() => processes.closeAll());
  const { sessionId } = (await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string };
  const before = processes.get(sessionId)!;
  await before.client.request({ type: "hold" });
  const busy = await call(`/api/agent/${sessionId}`, { type: "reload" });
  assert.equal(busy.status, 409);
  assert.deepEqual(await busy.json(), { error: "Wait for the current response to finish before reloading." });
  await before.client.request({ type: "release" });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await (await call(`/api/agent/${sessionId}`, { type: "reload" })).json(), { success: true, data: null });
  const after = processes.get(sessionId);
  assert.ok(after && after !== before, "another process");
  assert.equal(before.client.running, false);
  assert.equal(after.cwd, before.cwd);
});

test("argument completions are empty until the bridge provides them", async (t) => {
  const { call, processes } = setup();
  t.after(() => processes.closeAll());
  const { sessionId } = (await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string };
  const res = await call(`/api/agent/${sessionId}`, { type: "get_argument_completions", name: "deploy", prefix: "pr" });
  assert.deepEqual(await res.json(), { success: true, data: null });
});
