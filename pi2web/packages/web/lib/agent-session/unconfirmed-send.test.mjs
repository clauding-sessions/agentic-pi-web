import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { countUserMessages, unconfirmedSendOutcome, withoutMessage } = await jiti.import("./unconfirmed-send.ts");
const { userMessageKey } = await jiti.import("@/lib/agent-session/prompt-recovery");

const user = (content) => ({ role: "user", content, timestamp: 1 });
const assistant = (text) => ({ role: "assistant", content: [{ type: "text", text }], timestamp: 1 });

function pending(overrides = {}) {
  const bubble = user("ship it");
  return {
    runId: 1,
    sid: "s1",
    message: "ship it",
    draftKey: "s1",
    parkedDraftKey: null,
    lastEntryIdAtSend: "e2",
    sameTextAfterSend: 0,
    bubble,
    key: userMessageKey(bubble),
    command: false,
    ...overrides,
  };
}

const read = (messages, entryIds) => ({ sid: "s1", seq: 2, messages, entryIds });

test("withoutMessage drops the message by identity, its last occurrence, and keeps the array when absent", () => {
  const a = user("a");
  const b = user("b");
  const c = user("a");
  const messages = [a, b, a, c];
  const dropped = withoutMessage(messages, a);
  assert.equal(dropped.length, 3);
  assert.equal(dropped[0], a, "the earlier occurrence stays");
  assert.equal(dropped[2], c, "an equal message is kept");
  assert.equal(withoutMessage(messages, user("a")), messages, "an equal message is not the same one");
});

test("countUserMessages counts user messages with the key only", () => {
  const key = userMessageKey(user("hi"));
  assert.equal(countUserMessages([user("hi"), assistant("hi"), user("hi"), user("other")], key), 2);
});

test("a read that shows one more user message with the text past the send's last entry: the prompt arrived (#1432)", () => {
  const outcome = unconfirmedSendOutcome(pending(), read(
    [user("first"), assistant("ok"), user("ship it")],
    ["e1", "e2", "e3"],
  ));
  assert.equal(outcome, "arrived");
});

test("a message with the same text the view already had past that entry does not count as the prompt", () => {
  const messages = [user("first"), assistant("ok"), user("ship it")];
  const entryIds = ["e1", "e2", "e3"];
  assert.equal(unconfirmedSendOutcome(pending({ sameTextAfterSend: 1 }), read(messages, entryIds)), "unconfirmed");
});

test("a read ending on the send's last entry: not received; a command stays unconfirmed", () => {
  const messages = [user("first"), assistant("ok")];
  const entryIds = ["e1", "e2"];
  assert.equal(unconfirmedSendOutcome(pending(), read(messages, entryIds)), "notReceived");
  assert.equal(unconfirmedSendOutcome(pending({ command: true }), read(messages, entryIds)), "unconfirmed");
});

test("a failed read, one past other entries, or one whose window lost the send's entry stays unconfirmed", () => {
  assert.equal(unconfirmedSendOutcome(pending(), null), "unconfirmed");
  assert.equal(unconfirmedSendOutcome(pending(), read([user("first"), assistant("ok"), assistant("more")], ["e1", "e2", "e3"])), "unconfirmed");
  assert.equal(unconfirmedSendOutcome(pending(), read([user("ship it")], ["e9"])), "unconfirmed");
});

test("a send into an empty session reads from the first entry", () => {
  const fresh = pending({ lastEntryIdAtSend: null });
  assert.equal(unconfirmedSendOutcome(fresh, read([user("ship it")], ["e1"])), "arrived");
  assert.equal(unconfirmedSendOutcome(fresh, read([], [])), "notReceived");
});
