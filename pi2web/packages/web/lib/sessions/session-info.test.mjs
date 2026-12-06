import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, tsconfigPaths: true });
const { cacheHitRate, sessionInfoSections, statsButtonSummary } = await jiti.import("./session-info.ts");

const translate = (key) => key;
const stats = {
  sessionId: "s1",
  sessionFile: "/home/me/.pi/agent/sessions/x/s1.jsonl",
  userMessages: 2,
  assistantMessages: 3,
  toolCalls: 4,
  toolResults: 4,
  totalMessages: 13,
  tokens: { input: 1200, output: 300, cacheRead: 600, cacheWrite: 200, total: 2300 },
  cost: 0.0123,
};

test("the stats button colors the context past 70% and 90%, and names every count in its tooltip", () => {
  assert.equal(statsButtonSummary(stats, { percent: 50, contextWindow: 200_000, tokens: 100_000 }, translate, "en").contextColor, "var(--text-muted)");
  assert.equal(statsButtonSummary(stats, { percent: 71, contextWindow: 200_000, tokens: 142_000 }, translate, "en").contextColor, "rgba(234,179,8,0.95)");
  const full = statsButtonSummary(stats, { percent: 91.4, contextWindow: 200_000, tokens: 182_800 }, translate, "en");
  assert.equal(full.contextColor, "var(--danger)");
  assert.equal(full.desktopContextText, "91% / 200k");
  assert.equal(full.mobileContextText, "91%");
  assert.equal(full.costText, "$0.01");
  assert.equal(full.tooltip, "session.input: 1,200  |  session.output: 300  |  session.cacheRead: 600  |  session.cacheWrite: 200  |  session.cost: $0.0123  |  session.context: 91.4% / 200,000");
  assert.equal(full.hasMobileValues, true);
});

test("an unknown fill shows a question mark on a desktop and nothing on a phone", () => {
  const summary = statsButtonSummary(null, { percent: null, contextWindow: 128_000, tokens: null }, translate, "en");
  assert.equal(summary.desktopContextText, "? / 128k");
  assert.equal(summary.mobileContextText, null);
  assert.equal(summary.costText, null);
  assert.equal(summary.hasMobileValues, false);
});

test("the cache hit rate counts reads over every input-class token, and is absent without cache use", () => {
  assert.equal(cacheHitRate(stats.tokens), 600 / 2000 * 100);
  assert.equal(cacheHitRate({ input: 10, output: 1, cacheRead: 0, cacheWrite: 0, total: 11 }), null);
});

test("the info panel's sections: copyable session and project rows, optional token rows", () => {
  const session = { id: "s1", cwd: "/repo/wt", projectRoot: "/repo", branch: "main", isWorktree: true, path: "", created: "", modified: "", messageCount: 0, firstMessage: "" };
  const sections = sessionInfoSections({ ...stats, sessionName: "Plan", totalActiveMs: 65_000 }, session, null, translate, "en");
  assert.deepEqual(sections.sessionRows.map((row) => [row.label, row.value, row.copyField]), [
    ["session.name", "Plan", null],
    ["session.file", stats.sessionFile, "file"],
    ["session.id", "s1", "id"],
    ["session.totalActive", "1m 5s", null],
  ]);
  assert.deepEqual(sections.projectRows.map((row) => [row.value, row.copyField]), [["/repo", "projectDir"], ["main", "gitBranch"], ["/repo/wt", "gitWorktree"]]);
  assert.deepEqual(sections.messageRows.at(-1), ["session.total", "13"]);
  assert.deepEqual(sections.tokenRows.map(([label]) => label), [
    "session.input", "session.output", "session.cacheRead", "session.cacheWrite", "session.total", "session.cost", "session.cacheHitRate",
  ]);

  const bare = sessionInfoSections({ ...stats, sessionFile: undefined, tokens: { ...stats.tokens, cacheRead: 0, cacheWrite: 0 }, cost: 0, contextUsage: { percent: null, contextWindow: 1000, tokens: null } }, null, null, translate, "en");
  assert.deepEqual(bare.sessionRows.map((row) => row.value), ["session.inMemory", "s1"]);
  assert.deepEqual(bare.projectRows, []);
  assert.deepEqual(bare.tokenRows.map(([label, value]) => `${label}=${value}`), ["session.input=1,200", "session.output=300", "session.total=2,300", "session.context=? / 1k"]);
});
