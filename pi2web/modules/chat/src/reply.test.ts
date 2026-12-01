import assert from "node:assert/strict";
import { test } from "node:test";
import { ReplyBuilder } from "./reply.ts";

const update = (assistantMessageEvent: Record<string, unknown>) => ({ type: "message_update", assistantMessageEvent });

test("rebuilds the reply so far from pi's deltas", () => {
  const reply = new ReplyBuilder();
  reply.apply({ type: "message_start", message: { role: "assistant", content: [], model: "m" } });
  reply.apply(update({ type: "thinking_start", contentIndex: 0 }));
  reply.apply(update({ type: "thinking_delta", contentIndex: 0, delta: "hmm" }));
  reply.apply(update({ type: "thinking_end", contentIndex: 0, content: "hmm." }));
  reply.apply(update({ type: "text_start", contentIndex: 1 }));
  reply.apply(update({ type: "text_delta", contentIndex: 1, delta: "Hel" }));
  reply.apply(update({ type: "text_delta", contentIndex: 1, delta: "lo" }));
  reply.apply(update({ type: "toolcall_start", contentIndex: 2, id: "c1", toolName: "bash" }));
  reply.apply(update({ type: "toolcall_delta", contentIndex: 2, delta: '{"command":' }));
  assert.deepEqual(reply.current, {
    role: "assistant",
    model: "m",
    content: [
      { type: "thinking", thinking: "hmm." },
      { type: "text", text: "Hello" },
      { type: "toolCall", id: "c1", name: "bash", arguments: {}, partialJson: '{"command":' },
    ],
  });
  assert.deepEqual(reply.toolCall(2), { id: "c1", toolName: "bash" });
  assert.equal(reply.toolCall(1), undefined);

  reply.apply(update({ type: "toolcall_end", contentIndex: 2, toolCall: { id: "c1", name: "bash", arguments: { command: "ls" } } }));
  assert.deepEqual(reply.current?.content[2], { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } });

  reply.apply({ type: "message_end", message: { role: "assistant", content: [] } });
  assert.equal(reply.current, undefined);
});

test("ignores other messages, stray deltas and bad indexes", () => {
  const reply = new ReplyBuilder();
  reply.apply(update({ type: "text_delta", contentIndex: 0, delta: "x" }));
  reply.apply({ type: "message_start", message: { role: "user", content: [{ type: "text", text: "q" }] } });
  assert.equal(reply.current, undefined);
  reply.apply({ type: "message_start", message: { role: "assistant", content: [] } });
  reply.apply(update({ type: "text_delta", contentIndex: 0, delta: "no block yet" }));
  reply.apply(update({ type: "text_start", contentIndex: -1 }));
  reply.apply(update({ type: "text_start", contentIndex: 1e9 }));
  assert.deepEqual(reply.current, { role: "assistant", content: [] });
  reply.apply({ type: "agent_end" });
  assert.equal(reply.current, undefined);
});
