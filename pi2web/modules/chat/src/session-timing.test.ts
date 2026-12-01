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

test("the file's active time is read incrementally as pi appends, and again after a rewrite", async (t) => {
  const { appendFileSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { sessionTotalActiveMs } = await import("./session-timing.ts");
  const dir = mkdtempSync(join(tmpdir(), "p2w-timing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "s.jsonl");
  const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
  const line = (id: string, s: number, role: string, text = "") => `${JSON.stringify({ type: "message", id, timestamp: at(s), message: { role, content: text } })}\n`;
  writeFileSync(file, line("u", 0, "user") + line("a", 4, "assistant", "ünïcödé"));
  assert.equal(await sessionTotalActiveMs(file), 4000);
  // Half a line, as pi writes it: not counted until it is whole.
  const next = line("t", 10, "toolResult");
  appendFileSync(file, next.slice(0, 20));
  assert.equal(await sessionTotalActiveMs(file), 4000);
  appendFileSync(file, next.slice(20));
  assert.equal(await sessionTotalActiveMs(file), 10_000);
  writeFileSync(file, line("u", 0, "user") + line("a", 1, "assistant"));
  assert.equal(await sessionTotalActiveMs(file), 1000, "a shorter file is read anew");
  assert.equal(await sessionTotalActiveMs(join(dir, "missing.jsonl")), undefined);
});
