// What a run's end reads as (Pi Web's subagent result rules, run-text.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { finalText, notFoundText, notificationText, runOutcome, type RunInfo } from "./run-text.ts";

const text = (t: string) => ({ type: "text", text: t });
const call = { type: "toolCall", name: "read" };

test("the result is every turn-ending answer plus the last message; its stop reason decides", () => {
  assert.deepEqual(runOutcome([{ content: [text("Looking"), call], stopReason: "toolUse" }, { content: [text("First")], stopReason: "stop" }, { content: [text("Second")], stopReason: "stop" }]), { status: "completed", result: "First\n\nSecond" });
  assert.deepEqual(runOutcome([{ content: [text("Half")], stopReason: "aborted" }]), { status: "aborted", result: "Half" });
  assert.deepEqual(runOutcome([{ content: [], stopReason: "error", errorMessage: "429 rate limited" }]), { status: "failed", error: "429 rate limited" });
  assert.deepEqual(runOutcome([]), { status: "failed", error: "The subagent ended without an answer." });
});

test("texts name the session id; a report says it is not the user; a resumed run's supersedes", () => {
  const run: RunInfo = { sessionId: "c1", sessionPath: "/s", parentSessionId: "p", parentToolCallId: "t", profile: "explore", description: "d", task: "x", runInBackground: true, status: "failed", createdAt: "", error: "boom", result: "part" };
  assert.equal(finalText(run), "Subagent c1 failed: boom\n\nPartial output:\n\npart");
  assert.equal(finalText({ ...run, status: "running" }), "Subagent c1 is running.");
  assert.match(notificationText(run), /^The following is a background subagent's report delivered by Pi Web, not a message from the user\./);
  assert.match(notificationText({ ...run, resumed: true }), /resumed run of subagent c1; it supersedes/);
  assert.equal(notFoundText("c9", [{ id: "c1", description: "Look" }]), "Subagent not found: c9\nThis session's latest subagents:\n- c1: Look");
});
