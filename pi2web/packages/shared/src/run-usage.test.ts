// A delegated run's usage (run-usage.ts): summed per provider and the model that answered.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runUsage } from "./run-usage.ts";

const usage = (n: number) => ({ input: n, output: n, cacheRead: 0, cacheWrite: 0, totalTokens: 2 * n, cost: { input: 0.5, output: 0.5, cacheRead: 0, cacheWrite: 0, total: 1 } });
const assistant = (provider: string, model: string, n: number, extra: Record<string, unknown> = {}) => ({ role: "assistant", provider, model, usage: usage(n), ...extra });

test("usage is summed per provider and the model that answered; other messages and odd numbers count nothing", () => {
  const records = runUsage([
    assistant("p", "m", 1, { responseModel: "m-2025" }),
    assistant("p", "m", 2, { responseModel: "m-2025" }),
    assistant("q", "m", 1),
    { role: "user", content: "u" },
    assistant("p", "m", Number.NaN),
    undefined,
  ]);
  assert.deepEqual(records.map((r) => [r.provider, r.model, r.usage.input, r.usage.totalTokens, r.usage.cost.total]), [["p", "m-2025", 3, 6, 2], ["q", "m", 1, 2, 1], ["p", "m", 0, 0, 1]]);
});
