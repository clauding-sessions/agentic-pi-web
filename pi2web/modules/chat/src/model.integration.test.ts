// Models, reasoning and statistics in the chat (T3.5) against the real system pi
// with a mock model: the selector's list, a switch, the cost and context use.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { has, realPiApp, stream } from "./test-support.ts";
import { skipWithoutPi as skip } from "@pi2web/server/testing";

let llm: MockLlm;
let home: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["Hello", " world"] });
  home = mkdtempSync(join(tmpdir(), "p2w-models-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

test("real pi: the selector's models, with pi's default and reasoning levels", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiApp(t, home, join(home, "agent"));
  const data = (await (await call(`/api/models?cwd=${encodeURIComponent(home)}`)).json()) as {
    modelList: { provider: string; id: string; name: string }[];
    defaultModel: unknown;
    thinkingLevels: Record<string, string[]>;
  };
  assert.deepEqual(data.modelList.map((m) => `${m.provider}/${m.id}`), ["mock/mock-1", "mock/mock-think"]);
  assert.equal(data.modelList[1]?.name, "Mock Think");
  assert.deepEqual(data.defaultModel, { provider: "mock", modelId: "mock-1" });
  assert.deepEqual(data.thinkingLevels["mock:mock-1"], ["off"]);
  assert.ok((data.thinkingLevels["mock:mock-think"] ?? []).includes("high"));
});

test("real pi: switching model and reasoning, then the reply's cost and context use", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiApp(t, home, join(home, "agent"));
  const res = await call("/api/agent/new", { cwd: home, type: "ensure_session", provider: "mock", modelId: "mock-think", thinkingLevel: "high" });
  const created = (await res.json()) as { sessionId: string; model: unknown; thinkingLevel: string };
  assert.deepEqual(created.model, { provider: "mock", modelId: "mock-think" });
  assert.equal(created.thinkingLevel, "high");
  const id = created.sessionId;

  await call(`/api/agent/${id}`, { type: "set_model", provider: "mock", modelId: "mock-1" });
  const page = await stream(call, id);
  await page.until(has("connected"));
  await call(`/api/agent/${id}`, { type: "prompt", message: "hello" });
  await page.until(has("prompt_done"));
  assert.equal((llm.requests.at(-1) as { model: string }).model, "mock-1", "the switch reached the model call");

  const stats = (await (await call(`/api/agent/${id}`, { type: "get_session_stats" })).json()) as { data: { cost: number; tokens: { total: number } } };
  assert.ok(stats.data.cost > 0, "the reply has a cost");
  assert.equal(stats.data.tokens.total, 12);
  const { state } = (await (await call(`/api/agent/${id}`)).json()) as {
    state: { contextUsage: { tokens: number; contextWindow: number }; totalActiveMs: number; model: { id: string } };
  };
  assert.equal(state.model.id, "mock-1");
  assert.equal(state.contextUsage.contextWindow, 100_000);
  assert.ok(state.contextUsage.tokens > 0);
  assert.equal(typeof state.totalActiveMs, "number");
  await page.close();
});
