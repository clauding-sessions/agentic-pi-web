import assert from "node:assert/strict";
import { test } from "node:test";
import { CODEMODE_SNAPSHOT_CALL_LIMIT, isDroppableEvent, toClientEvent } from "./events.ts";
import { withoutMessageSignatures } from "@pi2web/shared/message-signatures";

test("drops what the browser never reads", () => {
  for (const type of ["turn_start", "turn_end", "entry_appended", "bash_execution_update"]) {
    assert.equal(toClientEvent({ type, entry: { big: "x" } }), null, type);
  }
  assert.equal(toClientEvent({ type: "message_start", message: { role: "system", content: "prompt" } }), null);
  assert.equal(toClientEvent({ type: "message_end", message: { role: "system", content: "prompt" } }), null);
});

test("passes pi's own events through unchanged", () => {
  const event = { type: "queue_update", steering: ["a"], followUp: [] };
  assert.equal(toClientEvent(event), event);
  assert.deepEqual(toClientEvent({ type: "agent_end", messages: [{ role: "assistant" }], willRetry: false }), { type: "agent_end" });
});

test("a message other than a reply starts with its role only", () => {
  const start = { type: "message_start", message: { role: "toolResult", content: [{ type: "image", data: "base64…" }] } };
  assert.deepEqual(toClientEvent(start), { type: "message_start", message: { role: "toolResult" } });
  const end = { type: "message_end", message: start.message };
  assert.equal(toClientEvent(end), end, "the end keeps the body");
});

test("removes provider signatures from replies and finished tool calls", () => {
  const message = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "t", thinkingSignature: "sig" },
      { type: "text", text: "a", textSignature: "sig" },
    ],
  };
  assert.deepEqual(toClientEvent({ type: "message_end", message }), {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "thinking", thinking: "t" }, { type: "text", text: "a" }] },
  });
  const plain = { role: "assistant", content: [{ type: "text", text: "a" }] };
  assert.equal(withoutMessageSignatures(plain), plain, "unchanged messages are not copied");
  const update = toClientEvent({
    type: "message_update",
    usage: {},
    assistantMessageEvent: { type: "toolcall_end", contentIndex: 0, toolCall: { id: "c", name: "read", arguments: {}, thoughtSignature: "s" } },
  });
  assert.deepEqual(update, {
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_end", contentIndex: 0, toolCall: { id: "c", name: "read", arguments: {} } },
  });
});

test("names the tool call on its deltas, which RPC sends without", () => {
  const ids = (index: number) => (index === 1 ? { id: "call-1", toolName: "bash" } : undefined);
  const delta = { type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: '{"c' } };
  assert.deepEqual(toClientEvent(delta, ids), {
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: '{"c', id: "call-1", toolName: "bash" },
  });
  const withPartial = { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a", partial: {} } };
  assert.deepEqual(toClientEvent(withPartial), {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "a" },
  });
});

test("nested tool calls stay slim and their updates are dropped", () => {
  const nested = { toolCallId: "p/1", toolName: "read", parentToolCallId: "p" };
  assert.deepEqual(toClientEvent({ type: "tool_execution_start", ...nested, args: { path: "x" } }), {
    type: "tool_execution_start",
    ...nested,
  });
  assert.equal(toClientEvent({ type: "tool_execution_update", ...nested, partialResult: {} }), null);
  assert.deepEqual(toClientEvent({ type: "tool_execution_end", ...nested, isError: false, result: { content: [] } }), {
    type: "tool_execution_end",
    toolCallId: "p/1",
    toolName: "read",
    isError: false,
    parentToolCallId: "p",
  });
});

test("a tool's end keeps its displayed result and run time", () => {
  const end = {
    type: "tool_execution_end",
    toolCallId: "c",
    toolName: "bash",
    isError: false,
    durationMs: 12,
    result: { content: [{ type: "text", text: "ok" }], details: { exit: 0 }, structuredContent: { raw: true } },
  };
  assert.deepEqual(toClientEvent(end), {
    type: "tool_execution_end",
    toolCallId: "c",
    toolName: "bash",
    isError: false,
    durationMs: 12,
    result: { content: [{ type: "text", text: "ok" }], details: { exit: 0 }, usage: undefined },
  });
});

test("a codemode snapshot keeps its newest calls and counts the rest", () => {
  const calls = Array.from({ length: CODEMODE_SNAPSHOT_CALL_LIMIT + 5 }, (_, i) => ({ i }));
  const event = toClientEvent({
    type: "tool_execution_update",
    toolCallId: "c",
    toolName: "codemode",
    args: { code: "…" },
    partialResult: { content: [], details: { calls } },
  });
  const details = (event?.partialResult as { details: { calls: { i: number }[]; omittedCalls: number } }).details;
  assert.equal(details.calls.length, CODEMODE_SNAPSHOT_CALL_LIMIT);
  assert.equal(details.calls[0]?.i, 5);
  assert.equal(details.omittedCalls, 5);
  assert.equal(event?.args, undefined, "the arguments went with the start");
});

test("a slow client may miss what a later event repairs, never a start or an end", () => {
  const update = (type: string) => ({ type: "message_update", assistantMessageEvent: { type, contentIndex: 0 } });
  for (const event of [update("text_delta"), update("toolcall_delta"), { type: "tool_execution_update" }, { type: "bash_output" }, { type: "heartbeat" }]) {
    assert.equal(isDroppableEvent(event), true, JSON.stringify(event));
  }
  for (const event of [update("text_start"), update("text_end"), { type: "message_end" }, { type: "tool_execution_end" }, { type: "prompt_done" }, null]) {
    assert.equal(isDroppableEvent(event), false, JSON.stringify(event));
  }
});
