// pi's `notices.*` derived from session entries (Pi Web's
// transcript-notices tests, taken over): cache misses with their cause,
// compaction resetting the scan, cache warming joined into one line, what a
// summary cost, reasoning a provider dropped (once, not on every replay), the
// notices on their messages, and a running session's tracker agreeing with
// the history.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionEntry } from "./files.ts";
import { attachTranscriptNotices, collectTranscriptNotices, NoticeTracker, sessionTranscriptNotices } from "./notices.ts";

let clock = Date.parse("2026-12-01T10:00:00Z");
const usage = (input: number, cacheRead: number, cacheWrite = 0) => ({ input, output: 10, cacheRead, cacheWrite, cost: { input: input * 3e-6, output: 0, cacheRead: cacheRead * 3e-7, cacheWrite: cacheWrite * 3.75e-6, total: 0.01 } });
function assistant(id: string, parentId: string | null, u: ReturnType<typeof usage>, extra: Record<string, unknown> = {}, gapMs = 1000): SessionEntry {
  clock += gapMs;
  return { type: "message", id, parentId, timestamp: new Date(clock).toISOString(), message: { role: "assistant", provider: "anthropic", model: "claude", timestamp: clock, usage: u, content: [], ...extra } };
}
const user = (id: string, parentId: string | null): SessionEntry => ({ type: "message", id, parentId, message: { role: "user", content: "hi" } });
const drop = (count: number) => ({ diagnostics: [{ type: "anthropic_input_transformations", details: { transformations: Array.from({ length: count }, () => ({ type: "thinking_dropped", reason: "signature" })) } }] });

test("a cache miss names its cause; a compaction resets the scan; aborted replies carry none", () => {
  const entries: SessionEntry[] = [
    user("u1", null),
    assistant("a1", "u1", usage(100, 0, 60_000)),
    user("u2", "a1"),
    assistant("a2", "u2", usage(62_000, 0), {}, 6 * 60_000),
    { type: "compaction", id: "c1", parentId: "a2", summary: "s", usage: usage(1000, 0) },
    user("u3", "c1"),
    assistant("a3", "u3", usage(70_000, 0)),
    user("u4", "a3"),
    assistant("a4", "u4", usage(70_000, 0), { stopReason: "aborted" }),
  ];
  const notices = collectTranscriptNotices(entries);
  const miss = notices.get("a2")?.[0];
  assert.equal(miss?.kind, "cache_miss");
  assert.equal(miss?.kind === "cache_miss" ? miss.idleMinutes : undefined, 6);
  assert.equal(notices.get("c1")?.[0]?.kind, "summary_cost");
  assert.equal(notices.get("a3"), undefined);
  assert.equal(notices.get("a4"), undefined);
});

test("back-to-back cache warming is one line on the message it follows, on its branch only", () => {
  const warm = (id: string, parentId: string): SessionEntry => ({ type: "usage", kind: "cache_warm", id, parentId, provider: "anthropic", model: "claude", timestamp: new Date(clock).toISOString(), usage: { ...usage(0, 1000), cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.02 } } });
  const entries: SessionEntry[] = [user("u1", null), assistant("a1", "u1", usage(10, 1000)), warm("w1", "a1"), warm("w2", "w1"), user("u2", "a1")];
  const onBranch = collectTranscriptNotices(entries, { leafId: "w2" });
  assert.deepEqual(onBranch.get("a1")?.map((n) => (n.kind === "cache_warm" ? Math.round(n.cost * 100) : -1)), [4]);
  assert.equal(collectTranscriptNotices(entries, { leafId: "u2" }).get("a1"), undefined);
});

test("dropped reasoning shows when it grows, not on every replay", () => {
  const entries: SessionEntry[] = [user("u1", null), assistant("a1", "u1", usage(10, 0), drop(1)), user("u2", "a1"), assistant("a2", "u2", usage(10, 0), drop(1)), user("u3", "a2"), assistant("a3", "u3", usage(10, 0), drop(2))];
  const notices = collectTranscriptNotices(entries);
  assert.deepEqual([notices.get("a1")?.[0]?.kind, notices.get("a2"), notices.get("a3")?.[0]?.kind], ["reasoning_dropped", undefined, "reasoning_dropped"]);
});

test("the settings pick which notices show; they land on their messages; the live tracker agrees", () => {
  const entries: SessionEntry[] = [user("u1", null), assistant("a1", "u1", usage(100, 0, 60_000)), user("u2", "a1"), assistant("a2", "u2", usage(62_000, 0))];
  const off = { cacheMisses: false, cacheWarming: false, compactionCosts: false, reasoningDrops: false };
  assert.equal(sessionTranscriptNotices(entries, off), undefined);
  const shown = sessionTranscriptNotices(entries, { ...off, cacheMisses: true });
  const context = attachTranscriptNotices({ messages: [{ role: "user" }, { role: "assistant" }], entryIds: ["u2", "a2"] }, shown);
  assert.equal((context.messages[1] as { transcriptNotices?: unknown[] }).transcriptNotices?.length, 1);
  assert.equal((context.messages[0] as { transcriptNotices?: unknown[] }).transcriptNotices, undefined);
  const tracker = new NoticeTracker(entries.slice(0, 3));
  assert.deepEqual(tracker.assistantEnded(entries[3]?.message), collectTranscriptNotices(entries).get("a2"));
});

test("cache warming pi appends during a run moves the live scan as the file's does (T6.6/3)", () => {
  const first = assistant("a1", "u1", usage(100, 0, 60_000));
  const warm: SessionEntry = { type: "usage", kind: "cache_warm", id: "w1", parentId: "a1", provider: "anthropic", model: "claude", timestamp: new Date(clock + 5 * 60_000).toISOString(), usage: usage(0, 60_000) };
  const entries: SessionEntry[] = [user("u1", null), first, warm, user("u2", "w1"), assistant("a2", "u2", usage(62_000, 0), {}, 8 * 60_000)];
  const expected = collectTranscriptNotices(entries).get("a2");
  assert.equal(expected?.[0]?.kind === "cache_miss" ? expected[0].idleMinutes : "none", undefined, "warmed three minutes before: no idle cause");
  const live = new NoticeTracker(entries.slice(0, 2));
  live.appended(warm);
  live.appended(entries[3] as SessionEntry);
  assert.deepEqual(live.assistantEnded(entries[4]?.message), expected);
  const unwarmed = new NoticeTracker(entries.slice(0, 2)).assistantEnded(entries[4]?.message);
  assert.equal(unwarmed[0]?.kind === "cache_miss" ? unwarmed[0].idleMinutes : undefined, 8);
});
