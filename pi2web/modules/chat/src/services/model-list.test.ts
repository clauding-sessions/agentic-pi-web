import assert from "node:assert/strict";
import { test } from "node:test";
import type { PiModel } from "@pi2web/pi-config";
import { buildModelsData } from "./model-list.ts";

const available: PiModel[] = [
  { provider: "zeta", id: "fast", name: "Fast" },
  { provider: "alpha", id: "deep", name: "Deep", reasoning: true, input: ["text", "image"] },
  { provider: "alpha", id: "deeper", reasoning: true, thinkingLevelMap: { max: "max" } },
];

test("unscoped: every model, by provider, with its reasoning levels and pi's default", () => {
  const data = buildModelsData(available, { defaultProvider: "alpha", defaultModel: "deep", defaultThinkingLevel: "low" }, false);
  assert.deepEqual(data.modelList.map((m) => `${m.provider}/${m.id}`), ["alpha/deep", "alpha/deeper", "zeta/fast"]);
  assert.deepEqual(data.models, { "alpha:deep": "Deep", "alpha:deeper": "deeper", "zeta:fast": "Fast" });
  assert.deepEqual(data.modelList[0]?.input, ["text", "image"]);
  assert.deepEqual(data.thinkingLevels["zeta:fast"], ["off"]);
  assert.deepEqual(data.thinkingLevels["alpha:deeper"], ["off", "minimal", "low", "medium", "high", "max"]);
  assert.deepEqual(data.thinkingLevelMaps, { "alpha:deeper": { max: "max" } });
  assert.deepEqual(data.defaultModel, { provider: "alpha", modelId: "deep" });
  assert.equal(data.defaultThinkingLevel, "low");
  assert.equal(data.isScoped, false);
});

test("a default that is not available is none", () => {
  const data = buildModelsData(available, { defaultProvider: "gone", defaultModel: "x" }, false);
  assert.equal(data.defaultModel, null);
});

test("enabledModels: its order, its pins, a level per model, and the scope=all view", () => {
  const settings = {
    enabledModels: ["zeta/fast", "alpha/*:high", "old-*"],
    defaultProvider: "alpha",
    defaultModel: "deeper",
    modelThinkingLevels: { "alpha/deeper": "medium" },
  };
  const data = buildModelsData(available, settings, false);
  assert.deepEqual(data.modelList.map((m) => m.id), ["fast", "deep", "deeper"]);
  assert.deepEqual(data.thinkingLevelPins, { "alpha/deep": "high", "alpha/deeper": "high" });
  assert.deepEqual(data.defaultModel, { provider: "alpha", modelId: "deeper" });
  assert.equal(data.defaultThinkingLevel, "high", "the pin wins over the per-model level");
  assert.equal(data.modelScopeWarnings, undefined, "a stale glob is quiet while others match");
  assert.equal(data.isScoped, true);
  assert.equal(buildModelsData(available, settings, true).modelList.length, 3);
  assert.equal(buildModelsData(available, settings, true).isScoped, false);
});

test("a scope that matches nothing falls back to every model and says why", () => {
  const data = buildModelsData(available, { enabledModels: ["nothing*"], defaultProvider: "zeta", defaultModel: "fast" }, false);
  assert.equal(data.modelList.length, 3);
  assert.deepEqual(data.modelScopeWarnings, ['No models match pattern "nothing*"']);
  assert.deepEqual(data.defaultModel, { provider: "zeta", modelId: "fast" });
});
