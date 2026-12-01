// The chat routes against the real system pi with a mock model: what a page
// sees of a run, a page joining mid-reply, Stop, and resuming a stopped session.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { AuthThrottle, Authenticator, ProcessManager, createApp, loadConfig, resolvePiPath } from "@pi2web/server";
import { chatModule } from "./index.ts";

const piPath = resolvePiPath(process.env);
const skip = piPath === undefined || spawnSync(piPath, ["--version"]).status !== 0 ? "pi not installed" : false;

type Event = { type: string } & Record<string, unknown>;
let llm: MockLlm;
let home: string;

before(async () => {
  if (skip) return;
  // Slow enough to join, and to stop, a reply while it streams.
  llm = await startMockLlm({ reply: () => ["Hel", "lo ", "wor", "ld"], delayMs: 200 });
  home = mkdtempSync(join(tmpdir(), "p2w-chat-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

function setup(t: { after(fn: () => unknown): void }, agentDir = join(home, "agent")) {
  const env = { HOME: home, PI_CODING_AGENT_DIR: agentDir, P2W_AUTH: "none" };
  const log = { info() {}, warn() {}, error() {} };
  const processes = new ProcessManager({
    piPath,
    env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: env.PI_CODING_AGENT_DIR, PI_OFFLINE: "1" },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log,
  });
  t.after(() => processes.closeAll());
  const app = createApp(
    {
      config: loadConfig(env),
      auth: new Authenticator(undefined, randomBytes(32)),
      throttle: new AuthThrottle(),
      log,
      pi: { ok: true, path: piPath ?? "", version: "1.7.0" },
      processes,
      version: "test",
    },
    [chatModule],
  );
  const call = (path: string, body?: unknown) =>
    app.request(`http://127.0.0.1${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { host: "127.0.0.1", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { call, processes };
}

/** A page's event stream, read in the background. */
async function stream(call: (path: string) => Response | Promise<Response>, sessionId: string) {
  const res = await call(`/api/agent/${sessionId}/events`);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: Event[] = [];
  let buffer = "";
  let wake = () => {};
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const data = /^data: (.*)$/m.exec(buffer.slice(0, end))?.[1];
        buffer = buffer.slice(end + 2);
        if (data) events.push(JSON.parse(data) as Event);
      }
      wake();
    }
  })();
  const until = async (ok: (events: Event[]) => boolean, ms = 20_000) => {
    const deadline = Date.now() + ms;
    while (!ok(events)) {
      if (Date.now() > deadline) assert.fail(`timed out; got ${events.map((e) => e.type).join(", ")}`);
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, 100);
      });
    }
  };
  return { events, until, close: () => reader.cancel() };
}

const has = (type: string) => (events: Event[]) => events.some((e) => e.type === type);
const textDeltas = (events: Event[]) =>
  events.filter((e) => e.type === "message_update" && (e.assistantMessageEvent as Event).type === "text_delta").length;

test("real pi: a run as the page sees it, and a page joining mid-reply", { skip, timeout: 60_000 }, async (t) => {
  const { call } = setup(t);
  const created = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as { sessionId: string };
  const page = await stream(call, created.sessionId);
  await page.until(has("connected"));
  const sent = (await (await call(`/api/agent/${created.sessionId}`, { type: "prompt", message: "hello" })).json()) as unknown;
  assert.deepEqual(sent, { success: true, data: { disposition: "started" } });

  await page.until((e) => textDeltas(e) >= 1);
  const late = await stream(call, created.sessionId);
  await late.until(has("message_start"));
  assert.deepEqual(late.events[0], { type: "connected", sessionId: created.sessionId, isStreaming: true, pendingExtensionUiIds: [] });
  const snapshot = late.events.find((e) => e.type === "message_start")?.message as { role: string; content: { text?: string }[] };
  assert.equal(snapshot.role, "assistant");
  assert.match(snapshot.content[0]?.text ?? "", /^Hel/, "the reply so far");

  await page.until(has("prompt_done"));
  await late.until(has("prompt_done"));
  const types = page.events.map((e) => e.type);
  for (const type of ["agent_start", "message_start", "message_end", "agent_end", "agent_settled", "user_message_entry"]) {
    assert.ok(types.includes(type), `${type} in ${types.join(", ")}`);
  }
  assert.ok(types.indexOf("agent_settled") < types.indexOf("prompt_done"));
  const entry = page.events.find((e) => e.type === "user_message_entry");
  assert.match(String(entry?.entryId), /^[0-9a-f]{8}$/);
  const reply = page.events.findLast((e) => e.type === "message_end")?.message as { role: string; content: { text: string }[] };
  assert.equal(reply.content[0]?.text, "Hello world");
  // The late page joined after the user message: its entry id comes with the run's end, from the file.
  assert.equal(late.events.some((e) => e.type === "user_message_entry"), false);
  await page.close();
  await late.close();
});

test("real pi: Stop ends the prompt as aborted", { skip, timeout: 60_000 }, async (t) => {
  const { call } = setup(t);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as { sessionId: string };
  const page = await stream(call, sessionId);
  await page.until(has("connected"));
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "hello" });
  await page.until((e) => textDeltas(e) >= 1);
  assert.equal((await call(`/api/agent/${sessionId}`, { type: "abort" })).status, 200);
  await page.until(has("prompt_done"));
  assert.deepEqual(page.events.find((e) => e.type === "prompt_done"), { type: "prompt_done", aborted: true });
  const running = (await (await call("/api/agent/running")).json()) as { runningSessionIds: string[] };
  assert.deepEqual(running.runningSessionIds, []);
  await page.close();
});

test("real pi: a stopped session resumes when a page opens its stream", { skip, timeout: 60_000 }, async (t) => {
  const { call, processes } = setup(t);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: home, type: "prompt", message: "hi" })).json()) as { sessionId: string };
  const first = await stream(call, sessionId);
  await first.until((e) => !e.some((x) => x.type === "connected" && x.isStreaming) || has("agent_settled")(e));
  await first.until(() => !processes.get(sessionId)?.running);
  await first.close();
  await processes.close(sessionId);
  assert.deepEqual(await (await call(`/api/sessions/${sessionId}/state`)).json(), { running: false });

  const page = await stream(call, sessionId);
  await page.until(has("connected"));
  const state = (await (await call(`/api/agent/${sessionId}?systemPrompt=0`)).json()) as { running: boolean; state: { messageCount: number } };
  assert.equal(state.running, true);
  assert.ok(state.state.messageCount >= 2, "pi reopened the saved conversation");
  await page.close();
});

test("real pi: /compact during a run waits for it, and a prompt during the compaction follows it", { skip, timeout: 90_000 }, async (t) => {
  const { call } = setup(t);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as { sessionId: string };
  const page = await stream(call, sessionId);
  await page.until(has("connected"));
  // Something to compact: one finished exchange.
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "first" });
  await page.until(has("prompt_done"));
  page.events.length = 0;

  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "second" });
  await page.until((e) => textDeltas(e) >= 1);
  const compacted = call(`/api/agent/${sessionId}`, { type: "compact" });
  await page.until(has("compaction_start"));
  const settled = page.events.find((e) => e.type === "agent_settled");
  assert.deepEqual(settled, { type: "agent_settled", aborted: false }, "the run finished, unstopped");
  const reply = page.events.findLast((e) => e.type === "message_end")?.message as { content: { text: string }[] };
  assert.equal(reply.content[0]?.text, "Hello world");

  const parked = (await (await call(`/api/agent/${sessionId}`, { type: "prompt", message: "third" })).json()) as unknown;
  assert.deepEqual(parked, { success: true, data: { queued: true } });
  assert.deepEqual(page.events.findLast((e) => e.type === "queue_update"), { type: "queue_update", steering: ["third"], followUp: [] });
  const result = await compacted;
  assert.equal(result.status, 200);
  await page.until((e) => e.filter((x) => x.type === "prompt_done").length >= 2);
  const types = page.events.map((e) => e.type);
  assert.ok(types.lastIndexOf("agent_start") > types.indexOf("compaction_end"), "the parked prompt ran after the compaction");
  await page.close();
});

test("real pi: reload starts pi again on the same conversation", { skip, timeout: 60_000 }, async (t) => {
  const { call, processes } = setup(t);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as { sessionId: string };
  const page = await stream(call, sessionId);
  await page.until(has("connected"));
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "remember me" });
  await page.until(has("prompt_done"));
  const before = processes.get(sessionId)?.client.pid;
  assert.deepEqual(await (await call(`/api/agent/${sessionId}`, { type: "reload" })).json(), { success: true, data: null });
  assert.notEqual(processes.get(sessionId)?.client.pid, before);
  const state = (await (await call(`/api/agent/${sessionId}?systemPrompt=0`)).json()) as { state: { messageCount: number } };
  assert.ok(state.state.messageCount >= 2, "the conversation is still there");
  await page.close();
});

test("real pi: an extension that fails to load is named to the page", { skip, timeout: 60_000 }, async (t) => {
  const agentDir = join(home, "agent-broken");
  cpSync(join(home, "agent"), agentDir, { recursive: true });
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(join(agentDir, "extensions", "bad.ts"), 'export default function () { throw new Error("broken on purpose"); }\n');
  const { call } = setup(t, agentDir);
  const res = await call("/api/agent/new", { cwd: home, type: "ensure_session" });
  assert.equal(res.status, 500);
  const { error } = (await res.json()) as { error: string };
  assert.match(error, /^Error: Failed to load extension ".*bad\.ts": .*broken on purpose/);
  assert.match(error, /Hint: Start without extensions/);
});

test("real pi: a dialog asked in session_start fails the start with the reason, at once", { skip, timeout: 60_000 }, async (t) => {
  // pi 1.7 reads stdin only after session_start, so nobody could answer it.
  const agentDir = join(home, "agent-asks");
  cpSync(join(home, "agent"), agentDir, { recursive: true });
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    join(agentDir, "extensions", "trust.ts"),
    'export default function (pi) { pi.on("session_start", async (_e, ctx) => { await ctx.ui.confirm("Trust?", "asked at start"); }); }\n',
  );
  const { call } = setup(t, agentDir);
  const started = Date.now();
  const res = await call("/api/agent/new", { cwd: home, type: "ensure_session" });
  assert.ok(Date.now() - started < 15_000, "no wait for the start timeout");
  assert.equal(res.status, 500);
  assert.match(((await res.json()) as { error: string }).error, /asks a question while the session starts \("Trust\?"\)/);
});
