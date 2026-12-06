/* eslint-disable @typescript-eslint/no-explicit-any -- the test reads JSON answers and events by path */
// Chat only and a model an extension provides, against the real system pi
// (T14.7, T7.4/5, Pi Web #804): pi runs Chat only without extensions, so it
// refuses such a model; the refusal says why instead of "Model not found". A
// session switched to Chat only warns that pi took another model in its place.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";
import { events } from "./remote.test-support.ts";

let llm: MockLlm;
let home: string;
const agentDir = () => join(home, "agent");
const work = () => join(home, "work");
const EXPLAINED = "ext/ext-1 is provided by an extension, and Chat only loads no extensions.";

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["Hi"] });
  home = mkdtempSync(join(tmpdir(), "p2w-chat-only-model-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
  mkdirSync(join(agentDir(), "extensions"));
  const model = { id: "ext-1", name: "Ext 1", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 };
  const provider = { baseUrl: llm.baseUrl, api: "openai-completions", apiKey: "k", models: [model] };
  writeFileSync(join(agentDir(), "extensions", "provider.ts"), `export default function (pi) {\n  pi.registerProvider("ext", ${JSON.stringify(provider)});\n}\n`);
  mkdirSync(work());
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const answer = async (res: Response | Promise<Response>): Promise<{ status: number; body: any }> => {
  const r = await res;
  return { status: r.status, body: await r.json() };
};

test("real pi: a new Chat-only session refuses an extension's model and says why", { skip, timeout: 120_000 }, async (t) => {
  const { call } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { status, body } = await answer(call("/api/agent/new", { cwd: work(), type: "prompt", message: "hi", toolNames: [], provider: "ext", modelId: "ext-1" }));
  assert.equal(status, 400);
  assert.equal(body.code, "prompt_rejected");
  assert.equal(body.error, `${EXPLAINED} Choose another model or tool preset.`);
});

test("real pi: switched to Chat only, a session warns that pi took another model; choosing it again is refused with the reason", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId } = (await answer(call("/api/agent/new", { cwd: work(), type: "prompt", message: "hi", provider: "ext", modelId: "ext-1" }))).body;
  for (let i = 0; i < 600 && (processes.get(sessionId)?.running ?? true); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await answer(call(`/api/agent/${sessionId}`, { type: "set_tools", toolNames: [] }))).body.data.recreated, true);
  const stream = await events(call as any, sessionId);
  t.after(() => stream.close());
  let notice: any;
  for (let i = 0; i < 300 && !notice; i++, await new Promise((r) => setTimeout(r, 100))) {
    notice = stream.seen.find((e) => e.type === "extension_ui_request" && e.method === "notify");
  }
  assert.equal(notice?.notifyType, "warning");
  assert.equal(notice?.message, `${EXPLAINED} This chat uses mock/mock-1 instead. Choose another model or tool preset.`);
  const refused = await answer(call(`/api/agent/${sessionId}`, { type: "set_model", provider: "ext", modelId: "ext-1" }));
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, `${EXPLAINED} Choose another model or tool preset.`);
  // pi's own word for a model nobody provides.
  assert.equal((await answer(call(`/api/agent/${sessionId}`, { type: "set_model", provider: "ext", modelId: "nope" }))).body.error, "Model not found: ext/nope");
});
