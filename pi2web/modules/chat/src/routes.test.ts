import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { RpcClient, type RpcClientOptions } from "@pi2web/pi-rpc";
import { FAKE_PI } from "@pi2web/pi-rpc/testing";
import { AuthThrottle, Authenticator, ProcessManager, createApp, loadConfig, type ServerContext } from "@pi2web/server";
import { chatModule } from "./index.ts";

function setup() {
  const log = { info() {}, warn() {}, error() {} };
  const processes = new ProcessManager({
    piPath: "/usr/bin/pi",
    env: { PATH: process.env.PATH },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log,
    shutdownGraceMs: 500,
    createClient: (o: RpcClientOptions) => new RpcClient({ ...o, command: process.execPath, args: [FAKE_PI, ...o.args] }),
  });
  const ctx: ServerContext = {
    config: loadConfig({ HOME: "/home/u", P2W_AUTH: "none" }),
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
  const state = (await (await call(`/api/agent/${created.sessionId}?systemPrompt=0`)).json()) as { running: boolean };
  assert.equal(state.running, true);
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
