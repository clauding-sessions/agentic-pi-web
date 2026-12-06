// A delegated run's usage (delegated-usage.ts): appended with pi's appendUsage, only in its shape.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appendDelegatedUsage } from "./delegated-usage.ts";
import type { ExtensionApi } from "./pi-api.ts";

test("a delegated run's usage is recorded with pi's appendUsage, only in its shape and kinds", () => {
  const recorded: unknown[] = [];
  const pi = { appendUsage: (record: unknown) => recorded.push(record) } as unknown as ExtensionApi;
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 } };
  appendDelegatedUsage(pi, { kind: "subagent", records: [{ provider: "p", model: "m", usage }], note: "Subagent c1: Look" });
  assert.deepEqual(recorded, [{ kind: "subagent", provider: "p", model: "m", usage, note: "Subagent c1: Look" }]);
  for (const bad of [{ kind: "subagent", records: [{ provider: "p", model: "m", usage: { ...usage, input: -1 } }], note: "n" }, { kind: "subagent", records: [], note: 3 }, { kind: "subagent", records: "x", note: "n" }, { kind: "other", records: [], note: "n" }]) {
    assert.throws(() => appendDelegatedUsage(pi, bad), /Invalid delegated usage/);
  }
  assert.equal(recorded.length, 1);
});
