// The composer's input functions (T3.4) against the real system pi with a mock
// model: steer and follow-up, queue modes, `!` commands and their full output,
// images, # session references, the auto-compaction and auto-retry switches.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { has, realPiApp, stream, textDeltas } from "./test-support.ts";
import { skipWithoutPi as skip, type Call } from "@pi2web/server/testing";

type T = { after(fn: () => unknown): void };
let llm: MockLlm;
let home: string;
const flaky = new Set<string>();

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request) => (JSON.stringify(request).includes("take your time") ? Array.from({ length: 20 }, (_, i) => `w${i} `) : ["Hello", " world"]),
    delayMs: 100,
    // The first request of a "flaky" prompt fails as an overloaded provider does.
    fail: (request) => {
      const text = JSON.stringify(request);
      const key = /flaky-\d+/.exec(text)?.[0];
      if (!key || flaky.has(key)) return undefined;
      flaky.add(key);
      return 503;
    },
  });
  home = mkdtempSync(join(tmpdir(), "p2w-input-"));
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

/** A server whose pi has an agent dir of its own: the switches below save to it. */
function setup(t: T) {
  const agentDir = mkdtempSync(join(home, "agent-"));
  writeMockAgentDir(agentDir, llm.baseUrl);
  return { ...realPiApp(t, home, agentDir), agentDir };
}

async function newSession(call: Call): Promise<string> {
  const res = await call("/api/agent/new", { cwd: home, type: "ensure_session" });
  return ((await res.json()) as { sessionId: string }).sessionId;
}

const lastRequest = () => JSON.stringify(llm.requests.at(-1));

test("real pi: a steer and a follow-up join a running reply", { skip, timeout: 60_000 }, async (t) => {
  const { call } = setup(t);
  const id = await newSession(call);
  const page = await stream(call, id);
  await page.until(has("connected"));
  await call(`/api/agent/${id}`, { type: "prompt", message: "take your time" });
  await page.until((e) => textDeltas(e) >= 1);
  const steer = await call(`/api/agent/${id}`, { type: "prompt", message: "steer this way", streamingBehavior: "steer" });
  assert.deepEqual(await steer.json(), { success: true, data: { disposition: "queued", queued: true } });
  await call(`/api/agent/${id}`, { type: "prompt", message: "and then this", streamingBehavior: "followUp" });
  await page.until((e) => e.some((x) => x.type === "queue_update" && (x.followUp as string[]).includes("and then this")));
  await page.until(has("prompt_done"), 40_000);
  const sent = llm.requests.map((r) => JSON.stringify(r));
  assert.ok(sent.some((r) => r.includes("steer this way")), "the steer reached the model");
  assert.ok(sent.some((r) => r.includes("and then this")), "the follow-up reached the model");
  assert.equal(page.events.filter((e) => e.type === "prompt_done").length, 1, "one prompt, one end");
  await page.close();
});

test("real pi: queue modes save to pi's settings and apply to open sessions", { skip, timeout: 60_000 }, async (t) => {
  const { call, agentDir } = setup(t);
  const id = await newSession(call);
  const put = await call("/api/queue-modes", { steeringMode: "all" }, "PUT");
  assert.deepEqual(await put.json(), { steeringMode: "all", followUpMode: "one-at-a-time" });
  const state = (await (await call(`/api/agent/${id}`)).json()) as { state: { steeringMode: string } };
  assert.equal(state.state.steeringMode, "all");
  const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")) as Record<string, unknown>;
  assert.equal(settings.steeringMode, "all");
  assert.equal(settings.defaultModel, "mock-1", "pi kept the other settings");
  assert.deepEqual(await (await call("/api/queue-modes")).json(), { steeringMode: "all", followUpMode: "one-at-a-time" });
});

test("real pi: a `!` command streams its output, and its cut-off output is readable in full", { skip, timeout: 60_000 }, async (t) => {
  const { call } = setup(t);
  const id = await newSession(call);
  const page = await stream(call, id);
  await page.until(has("connected"));
  // pi writes the session file with the first reply.
  await call(`/api/agent/${id}`, { type: "prompt", message: "hi" });
  await page.until(has("prompt_done"));
  const res = await call(`/api/agent/${id}`, { type: "bash", command: "seq 1 5000; sleep 0.5" });
  const { data } = (await res.json()) as { data: { exitCode: number; truncated: boolean; fullOutputPath: string } };
  assert.equal(data.exitCode, 0);
  assert.equal(data.truncated, true);
  assert.ok(page.events.some((e) => e.type === "bash_output" && e.command === "seq 1 5000; sleep 0.5"), "the output streamed");
  const full = await call(`/api/agent/${id}/bash-output?path=${encodeURIComponent(data.fullOutputPath)}`);
  assert.equal(full.status, 200);
  const { output } = ((await full.json()) as { data: { output: string } }).data;
  assert.ok(output.startsWith("1\n2\n") && output.includes("\n5000"), "the whole output");
  await page.close();
});

test("real pi: an image reaches the model", { skip, timeout: 60_000 }, async (t) => {
  const { call } = setup(t);
  const id = await newSession(call);
  const page = await stream(call, id);
  await page.until(has("connected"));
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await call(`/api/agent/${id}`, { type: "prompt", message: "what is this", images: [{ type: "image", data: png, mimeType: "image/png" }] });
  await page.until(has("prompt_done"));
  assert.ok(lastRequest().includes(`data:image/png;base64,${png}`));
  await page.close();
});

test("real pi: a # session reference quotes the other session to the model", { skip, timeout: 60_000 }, async (t) => {
  const { call } = setup(t);
  const quoted = await newSession(call);
  const first = await stream(call, quoted);
  await first.until(has("connected"));
  await call(`/api/agent/${quoted}`, { type: "prompt", message: "apples are red" });
  await first.until(has("prompt_done"));
  await first.close();

  const id = await newSession(call);
  const page = await stream(call, id);
  await page.until(has("connected"));
  await call(`/api/agent/${id}`, { type: "prompt", message: `what did we say in [fruit](#session:${quoted})?` });
  await page.until(has("prompt_done"));
  const request = lastRequest();
  assert.match(request, /<session-reference title=\\"fruit\\" id=\\"[0-9a-f-]+\\"/);
  assert.match(request, /User: apples are red\\n\\nAssistant: Hello world/);
  assert.ok(!request.includes("#session:"), "the token was expanded");
  await page.close();
});

test("real pi: the auto-compaction and auto-retry switches", { skip, timeout: 60_000 }, async (t) => {
  const { call } = setup(t);
  const id = await newSession(call);
  const page = await stream(call, id);
  await page.until(has("connected"));
  await call(`/api/agent/${id}`, { type: "set_auto_compaction", enabled: false });
  const state = (await (await call(`/api/agent/${id}`)).json()) as { state: { autoCompactionEnabled: boolean } };
  assert.equal(state.state.autoCompactionEnabled, false);

  // A provider error pi retries, and the page sees the retry.
  await call(`/api/agent/${id}`, { type: "prompt", message: "flaky-1" });
  await page.until(has("prompt_done"));
  assert.ok(page.events.some((e) => e.type === "auto_retry_start"), "pi retried");
  const reply = page.events.findLast((e) => e.type === "message_end")?.message as { content: { text: string }[] };
  assert.equal(reply.content[0]?.text, "Hello world");

  page.events.length = 0;
  await call(`/api/agent/${id}`, { type: "set_auto_retry", enabled: false });
  await call(`/api/agent/${id}`, { type: "prompt", message: "flaky-2" });
  await page.until(has("prompt_done"));
  assert.equal(page.events.some((e) => e.type === "auto_retry_start"), false, "switched off: no retry");
  await page.close();
});
