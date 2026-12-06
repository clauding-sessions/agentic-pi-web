import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// The transcript's rows: a finished turn folds its steps above its answer, the live turn shows flat.

const jiti = createJiti(import.meta.url, { interopDefault: true, tsconfigPaths: true });
const { layoutTranscript, lastUserIndex, showsTimestamp, turnRefIndices } = await jiti.import("./transcript-layout.ts");
const { getTurnAnchors } = await jiti.import("@pi2web/shared/message-display");

const user = (text, timestamp = 1000) => ({ role: "user", content: text, timestamp });
const toolCall = (id) => ({ role: "assistant", content: [{ type: "toolCall", toolCallId: id, toolName: "read", input: { path: "a.txt" } }], stopReason: "toolUse", timestamp: 2000, durationMs: 100 });
const result = (id) => ({ role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 2500 });
// Each response ends 1 s after it started (pi records its duration).
const answer = (text, timestamp = 3000) => ({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp, durationMs: 1000 });

function layout(messages, overrides = {}) {
  const turnAnchors = getTurnAnchors(messages);
  return layoutTranscript({
    messages,
    turnAnchors,
    entryIds: messages.map((_, index) => `e${index}`),
    live: false,
    isStreaming: false,
    refIndexByMessage: turnRefIndices(messages, turnAnchors),
    search: null,
    finalAnswerViews: new WeakMap(),
    toolResults: new Map(),
    cwd: "/project",
    ...overrides,
  });
}

test("folds a finished turn's tool calls above its answer", () => {
  const messages = [user("read it"), toolCall("c1"), result("c1"), answer("Done.")];
  const rows = layout(messages);
  assert.deepEqual(rows.map((row) => row.kind), ["message", "process", "message"]);
  const [prompt, process, reply] = rows;
  assert.equal(prompt.index, 0);
  assert.equal(process.messageCount, 1);
  assert.equal(process.toolCallCount, 1);
  assert.equal(process.answered, true, "an answer below starts the details folded");
  assert.equal(process.reveal, false);
  assert.deepEqual(process.steps.map((step) => step.index), [1]);
  assert.equal(reply.index, 3);
  assert.equal(reply.options.messageOverride.content[0].text, "Done.");
  assert.equal(process.durationMs, 3000, "from the prompt to the end of the answer");
});

test("shows the turn a run is still answering flat", () => {
  const messages = [user("read it"), toolCall("c1"), result("c1"), answer("Done.")];
  const rows = layout(messages, { live: true });
  assert.deepEqual(rows.map((row) => [row.kind, row.index]), [["message", 0], ["message", 1], ["message", 2], ["message", 3]]);
});

test("puts a short turn's time under its answer when nothing folds", () => {
  const rows = layout([user("hi"), answer("Hello.", 4000)]);
  assert.deepEqual(rows.map((row) => row.kind), ["message", "message"]);
  assert.equal(rows[1].options.turnDurationMs, 4000);
});

test("opens the details a search hit is in", () => {
  const messages = [user("read it"), toolCall("c1"), result("c1"), answer("Done.")];
  const [, process] = layout(messages, { search: { entryId: "e1" } });
  assert.equal(process.reveal, true);
});

test("offers Compact under a last answer that was cut off", () => {
  const cut = { role: "assistant", content: [], stopReason: "length", timestamp: 3000 };
  const rows = layout([user("write"), toolCall("c1"), result("c1"), cut]);
  assert.equal(rows.at(-1).options.recoverTruncation, true);
});

test("numbers the minimap's refs and finds the last prompt", () => {
  const messages = [user("a"), answer("A"), user("b"), answer("B")];
  const anchors = getTurnAnchors(messages);
  assert.deepEqual([...turnRefIndices(messages, anchors)], [[0, 0], [1, 1], [2, 2], [3, 3]]);
  assert.equal(lastUserIndex(messages), 2);
  assert.equal(lastUserIndex([answer("x")]), -1);
});

test("shows the time on a turn's last assistant message only, not on the streaming tail", () => {
  const messages = [user("a"), toolCall("c1"), result("c1"), answer("A")];
  const anchors = getTurnAnchors(messages);
  assert.equal(showsTimestamp(messages[1], 1, messages, anchors, false), false);
  assert.equal(showsTimestamp(messages[3], 3, messages, anchors, false), true);
  assert.equal(showsTimestamp(messages[3], 3, messages, anchors, true), false);
  assert.equal(showsTimestamp(messages[0], 0, messages, anchors, false), false);
});
