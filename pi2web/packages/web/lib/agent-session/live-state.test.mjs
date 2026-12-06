import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { asConcreteThinkingLevel, normalizeQueuedMessages, readCompactResult } = await jiti.import("./live-state.ts");

test("queued messages default to empty queues", () => {
  assert.deepEqual(normalizeQueuedMessages(null), { steering: [], followUp: [] });
  assert.deepEqual(normalizeQueuedMessages({ steering: ["a"] }), { steering: ["a"], followUp: [] });
});

test("auto and no level are no concrete level", () => {
  assert.equal(asConcreteThinkingLevel("auto"), null);
  assert.equal(asConcreteThinkingLevel(null), null);
  assert.equal(asConcreteThinkingLevel(""), null);
  assert.equal(asConcreteThinkingLevel("high"), "high");
});

test("a compaction result needs both token counts", () => {
  assert.deepEqual(readCompactResult({ tokensBefore: 10, estimatedTokensAfter: 4 }, "manual"), { reason: "manual", tokensBefore: 10, estimatedTokensAfter: 4 });
  assert.equal(readCompactResult({ tokensBefore: 10 }, "manual"), null);
  assert.equal(readCompactResult(null, "manual"), null);
  assert.equal(readCompactResult("done", "manual"), null);
});
