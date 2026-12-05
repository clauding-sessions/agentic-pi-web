import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, tsconfigPaths: true });
const { contextUsageKey, modelKey, recentUserInputs, sessionStatsKey, toolResultsById, toolsEditable, userInputText } = await jiti.import("./chat-session-view.ts");

test("keeps the distinct prompts sent, oldest first, for the composer's history", () => {
  const messages = [
    { role: "user", content: "first" },
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
    { role: "user", content: [{ type: "text", text: "second" }, { type: "image", data: "", mimeType: "image/png" }] },
    { role: "user", content: "first" },
    { role: "user", content: "  " },
  ];
  assert.deepEqual(recentUserInputs(messages), ["second", "first"]);
  assert.deepEqual(recentUserInputs(messages, 1), ["first"]);
  assert.equal(userInputText(messages[1]), null);
});

test("adds the stored tool results to the running ones", () => {
  const running = new Map([["a", { role: "toolResult", toolCallId: "a" }]]);
  const stored = { role: "toolResult", toolCallId: "b" };
  const map = toolResultsById(running, [stored, { role: "user", content: "x" }]);
  assert.deepEqual([...map.keys()], ["a", "b"]);
  assert.equal(running.size, 1, "the running map stays as it was");
});

test("offers the tool switches in the user's own sessions only", () => {
  assert.equal(toolsEditable(null, true), true);
  assert.equal(toolsEditable(null, false), false);
  assert.equal(toolsEditable({ id: "s" }, false), true);
  assert.equal(toolsEditable({ id: "s", relation: { kind: "side" } }, false), false);
  assert.equal(toolsEditable({ id: "s", relation: { kind: "workflow", builder: true } }, false), false);
  assert.equal(modelKey({ provider: "p", modelId: "m" }), "p:m");
});

test("changes the numbers' keys only when a number changes", () => {
  const stats = {
    sessionId: "s", userMessages: 1, assistantMessages: 1, toolCalls: 0, toolResults: 0, totalMessages: 2,
    tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 }, cost: 0.01,
  };
  assert.equal(sessionStatsKey({ ...stats, tokens: { ...stats.tokens } }), sessionStatsKey(stats));
  assert.notEqual(sessionStatsKey({ ...stats, cost: 0.02 }), sessionStatsKey(stats));
  assert.equal(sessionStatsKey(null), null);
  assert.equal(contextUsageKey({ percent: null, contextWindow: 1000, tokens: null }), "null|1000|null");
  assert.equal(contextUsageKey(null), null);
});
