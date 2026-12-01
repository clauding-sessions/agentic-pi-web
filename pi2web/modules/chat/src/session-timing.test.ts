import assert from "node:assert/strict";
import { test } from "node:test";
import { computeSessionTotalActiveMs } from "./session-timing.ts";

test("active time counts the agent's work, not the human's pauses", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
  const entries = [
    { type: "message", id: "u1", timestamp: at(0), message: { role: "user" } },
    { type: "message", id: "a1", timestamp: at(5), message: { role: "assistant" } },
    { type: "message", id: "u2", timestamp: at(100), message: { role: "user" } },
    { type: "model_change", id: "m", timestamp: at(101) },
    { type: "message", id: "a2", timestamp: at(103), message: { role: "assistant" } },
    { type: "message", id: "b", timestamp: at(200), message: { role: "bashExecution" } },
    { type: "compaction", id: "c", timestamp: at(210) },
  ];
  assert.equal(computeSessionTotalActiveMs(entries), (5 + 3 + 10) * 1000);
});
