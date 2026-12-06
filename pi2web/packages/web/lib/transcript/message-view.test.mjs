import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// A transcript message's model: text, images, the stats line and the times it shows.

const jiti = createJiti(import.meta.url, { interopDefault: true, tsconfigPaths: true });
const {
  assistantStats,
  formatDurationPart,
  formatMessageBytes,
  haveSameRelevantToolEntries,
  imageSource,
  thinkingSecondsFromFile,
  toolCallDurations,
  userMessageText,
} = await jiti.import("./message-view.ts");

test("a user message's text has \\n line endings, whatever the file holds", () => {
  assert.equal(userMessageText({ role: "user", content: "a\r\nb\rc" }), "a\nb\nc");
  assert.equal(userMessageText({ role: "user", content: [{ type: "text", text: "one" }, { type: "image", source: { type: "url", url: "x" } }, { type: "text", text: "two" }] }), "one\ntwo");
});

test("reads both image shapes: a source object and pi-ai's flat data", () => {
  assert.equal(imageSource({ type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } }), "data:image/png;base64,AAA");
  assert.equal(imageSource({ type: "image", source: { type: "url", url: "https://x/y.png" } }), "https://x/y.png");
  assert.equal(imageSource({ type: "image", data: "BBB", mimeType: "image/jpeg" }), "data:image/jpeg;base64,BBB");
  assert.equal(imageSource({ type: "image" }), "");
});

test("names sizes in B, KB and MB", () => {
  assert.equal(formatMessageBytes(999), "999 B");
  assert.equal(formatMessageBytes(150_400), "150 KB");
  assert.equal(formatMessageBytes(2_345_678), "2.3 MB");
});

test("a stopped answer's stats start with the stop, and the turn's time ends them", () => {
  const usage = { input: 1_234, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } };
  const stats = assistantStats(usage, { label: "Stopped" }, { label: "took 12s", time: "12s" });
  assert.deepEqual(stats.map((part) => part.text), ["Stopped", "·", "1.2k", "·", "12s"]);
  assert.deepEqual(assistantStats(undefined, { label: "Stopped" }, null).map((part) => part.text), ["Stopped"]);
});

test("the words around a duration stay as hidden text, wherever the language puts them", () => {
  assert.deepEqual(formatDurationPart("took 12s", "12s"), { icon: "clock", before: "took ", text: "12s", after: "" });
  assert.deepEqual(formatDurationPart("12s gedauert", "12s"), { icon: "clock", before: "", text: "12s", after: " gedauert" });
  assert.deepEqual(formatDurationPart("—", "12s"), { text: "—" });
});

test("thinking time comes from pi's recorded duration, else from the previous message", () => {
  assert.equal(thinkingSecondsFromFile({ role: "assistant", content: [], durationMs: 4_400, timestamp: 100_000 }, 0), 4);
  assert.equal(thinkingSecondsFromFile({ role: "assistant", content: [], timestamp: 10_000 }, 3_000), 7);
  assert.equal(thinkingSecondsFromFile({ role: "assistant", content: [], timestamp: 10_000 }, 9_800), undefined);
  assert.equal(thinkingSecondsFromFile({ role: "assistant", content: [] }, undefined), undefined);
});

test("tool durations: the recorded time, else the timestamps, never a blink under 100ms", () => {
  const results = new Map([
    ["recorded", { role: "toolResult", durationMs: 2_500, timestamp: 99_999 }],
    ["stamped", { role: "toolResult", timestamp: 1_800 }],
    ["quick", { role: "toolResult", durationMs: 40 }],
  ]);
  assert.deepEqual([...toolCallDurations(results, 1_000)], [["recorded", 2_500], ["stamped", 800]]);
  assert.equal(toolCallDurations(undefined, 1_000).size, 0);
});

test("only the message's own tool calls decide whether it renders again", () => {
  const message = { role: "assistant", content: [{ type: "toolCall", toolCallId: "mine" }] };
  const result = {};
  const before = new Map([["mine", result], ["other", {}]]);
  assert.equal(haveSameRelevantToolEntries(message, before, new Map([["mine", result]])), true);
  assert.equal(haveSameRelevantToolEntries(message, before, new Map([["mine", {}]])), false);
  assert.equal(haveSameRelevantToolEntries({ role: "user", content: "" }, before, new Map()), true);
});
