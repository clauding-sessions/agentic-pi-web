// A delegated run's outcome (run-outcome.ts): Pi Web's result rule, and the run's messages as pi projects them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runMessages, runOutcome } from "./run-outcome.ts";

const text = (t: string) => ({ type: "text", text: t });
const call = { type: "toolCall", name: "read" };

test("the result is every turn-ending answer plus the last message; its stop reason decides", () => {
  assert.deepEqual(runOutcome([{ content: [text("Looking"), call], stopReason: "toolUse" }, { content: [text("First")], stopReason: "stop" }, { content: [text("Second")], stopReason: "stop" }]), { status: "completed", result: "First\n\nSecond" });
  assert.deepEqual(runOutcome([{ content: [text("Half")], stopReason: "aborted" }]), { status: "aborted", result: "Half" });
  // A request stopped before any output passes the text over to the message before it; the status stays aborted.
  assert.deepEqual(runOutcome([{ content: [text("Done")], stopReason: "stop" }, { content: [], stopReason: "aborted" }]), { status: "aborted", result: "Done" });
  assert.deepEqual(runOutcome([{ content: [], stopReason: "error", errorMessage: "429 rate limited" }]), { status: "failed", error: "429 rate limited" });
  assert.deepEqual(runOutcome([], "The task on Box"), { status: "failed", error: "The task on Box ended without an answer." });
});

test("a context edit drops or rewrites its target, the latest edit winning; other entries count nothing", () => {
  const message = (id: string, t: string) => ({ type: "message", id, message: { role: "assistant", content: [text(t)], stopReason: "stop" } });
  const messages = runMessages([
    message("a", "draft"),
    { type: "context_edit", targetId: "a", replacement: null },
    message("b", "first"),
    { type: "context_edit", targetId: "b", replacement: { content: "rewritten" } },
    { type: "context_edit", targetId: "b", replacement: { content: [text("final")] } },
    { type: "message", id: "u", message: { role: "user", content: "hi" } },
    message("c", "kept"),
  ]);
  assert.deepEqual(runOutcome(messages), { status: "completed", result: "final\n\nkept" });
});
