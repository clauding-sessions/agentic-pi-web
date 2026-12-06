import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { compactResultText, modelSelectorOptions, thinkingLevelLabel, toolPresetDescription, toolPresetLabel } = await jiti.import("./controls.ts");
const { menuMaxHeight } = await jiti.import("@/components/chat-input/MenuStyle");

const t = (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key);

test("model options come from the model list, else from the names under the current provider", () => {
  const list = [{ id: "m1", name: "Model 1", provider: "p", providerName: "Provider", input: ["text"] }];
  assert.deepEqual(modelSelectorOptions(list, { other: "Other" }, null), [
    { provider: "p", providerName: "Provider", modelId: "m1", name: "Model 1" },
  ]);
  assert.deepEqual(modelSelectorOptions([], { m2: "Model 2" }, { provider: "q", modelId: "m2" }), [
    { provider: "q", modelId: "m2", name: "Model 2" },
  ]);
  assert.deepEqual(modelSelectorOptions(undefined, { m2: "Model 2" }, null), [
    { provider: "unknown", modelId: "m2", name: "Model 2" },
  ]);
  assert.deepEqual(modelSelectorOptions(undefined, undefined, null), []);
});

test("the reasoning label names the level as the model calls it", () => {
  assert.equal(thinkingLevelLabel(undefined, null), "auto");
  assert.equal(thinkingLevelLabel("auto", { high: "deep" }), "auto");
  assert.equal(thinkingLevelLabel("high", null), "high");
  assert.equal(thinkingLevelLabel("high", { high: "deep" }), "deep");
  // A level the map leaves out, or maps to null, keeps pi's name.
  assert.equal(thinkingLevelLabel("low", { high: "deep", low: null }), "low");
});

test("the tool preset reads as its menu entry; the empty preset is Chat only", () => {
  assert.equal(toolPresetLabel(undefined, t), "configured");
  assert.equal(toolPresetLabel("none", t), "chat.chatOnly");
  assert.equal(toolPresetLabel("read-only", t), "read-only");
  assert.equal(toolPresetLabel("full", t), "full");
  assert.equal(toolPresetDescription("configured", t), "chat.configuredTools");
  assert.equal(toolPresetDescription("read-only", t), 'chat.readOnlyTools {"count":4}');
  assert.equal(toolPresetDescription("full", t), "chat.allBuiltInTools");
});

test("a finished compaction names its reason, unless it was asked for", () => {
  const result = { tokensBefore: 120000, estimatedTokensAfter: 20000 };
  assert.match(compactResultText({ ...result, reason: "manual" }, t), /^chat\.compacted 120k -> 20k tokens \(chat\.tokensSaved/);
  // The reason carries its own trailing space before the separator: two spaces, as the composer always showed it.
  assert.match(compactResultText({ ...result, reason: "overflow" }, t), /^Overflow {2}120k -> 20k tokens/);
});

test("a menu is capped by its own limits and, once measured, by the room above the composer", () => {
  assert.equal(menuMaxHeight("48vh, 400px", null), "min(48vh, 400px)");
  assert.equal(menuMaxHeight("72.8vh, 598px", 230), "min(72.8vh, 598px, 230px)");
});
