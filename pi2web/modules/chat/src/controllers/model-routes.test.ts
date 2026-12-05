import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiApp } from "../test-support.ts";

test("models: pi's available models with pi's default and reasoning levels", async (t) => {
  const agentDir = mkdtempSync(join(tmpdir(), "p2w-models-"));
  t.after(() => rmSync(agentDir, { recursive: true, force: true }));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "alpha", defaultModel: "deep-2", enabledModels: ["deep*"] }));
  const { call, processes } = fakePiApp({ PI_CODING_AGENT_DIR: agentDir });
  t.after(() => processes.closeAll());
  const scoped = (await (await call(`/api/models?cwd=${encodeURIComponent(tmpdir())}`)).json()) as Record<string, unknown>;
  assert.deepEqual(scoped.modelList, [{ id: "deep-2", name: "Deep", provider: "alpha", providerName: "alpha", input: ["text", "image"] }]);
  assert.deepEqual(scoped.defaultModel, { provider: "alpha", modelId: "deep-2" });
  assert.deepEqual((scoped.thinkingLevels as Record<string, string[]>)["alpha:deep-2"], ["off", "minimal", "low", "medium", "high"]);
  assert.equal(scoped.isScoped, true);
  const all = (await (await call("/api/models?scope=all")).json()) as { modelList: unknown[] };
  assert.equal(all.modelList.length, 2);
  assert.equal((await call("/api/models?scope=some")).status, 400);
});

test("a new session starts on the bar's model and reasoning level; an unknown model is refused as a prompt", async (t) => {
  const { call, processes } = fakePiApp();
  t.after(() => processes.closeAll());
  const ok = await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session", provider: "alpha", modelId: "deep-2", thinkingLevel: "high" });
  assert.equal(ok.status, 200);
  const bad = await call("/api/agent/new", { cwd: tmpdir(), type: "prompt", message: "hi", provider: "x", modelId: "missing" });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: "Model not found: x/missing", code: "prompt_rejected", accepted: false });
  assert.equal((await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session", thinkingLevel: "loud" })).status, 400);
});

test("the live state carries context use, active time and the queue, as Pi Web's did", async (t) => {
  const { call, processes } = fakePiApp();
  t.after(() => processes.closeAll());
  const { sessionId } = (await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string };
  const { state } = (await (await call(`/api/agent/${sessionId}`)).json()) as { state: Record<string, unknown> };
  assert.deepEqual(state.contextUsage, { tokens: 12, contextWindow: 1000, percent: 1.2 });
  assert.equal(state.totalActiveMs, 0, "no file yet");
  assert.equal(state.isPromptRunning, false);
  assert.equal(state.isBashRunning, false);
  assert.deepEqual(state.queuedMessages, { steering: [], followUp: [] });
  const posted = (await (await call(`/api/agent/${sessionId}`, { type: "get_state" })).json()) as { data: Record<string, unknown> };
  assert.deepEqual(posted.data.contextUsage, state.contextUsage, "the command answers the same");
});
