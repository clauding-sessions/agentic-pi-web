// What a run's end reads as (Pi Web's subagent result rules, run-text.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { finalText, notFoundText, notificationText, type RunInfo } from "./run-text.ts";

test("texts name the session id; a report says it is not the user; a resumed run's supersedes", () => {
  const run: RunInfo = { sessionId: "c1", sessionPath: "/s", parentSessionId: "p", parentToolCallId: "t", profile: "explore", description: "d", task: "x", runInBackground: true, status: "failed", createdAt: "", error: "boom", result: "part" };
  assert.equal(finalText(run), "Subagent c1 failed: boom\n\nPartial output:\n\npart");
  assert.equal(finalText({ ...run, status: "running" }), "Subagent c1 is running.");
  assert.match(notificationText(run), /^The following is a background subagent's report delivered by Pi2Web, not a message from the user\./);
  assert.match(notificationText({ ...run, resumed: true }), /resumed run of subagent c1; it supersedes/);
  assert.equal(notFoundText("c9", [{ id: "c1", description: "Look" }]), "Subagent not found: c9\nThis session's latest subagents:\n- c1: Look");
});

test("an isolated run's text says where its worktree is, in the parent's words, never git's", () => {
  const run: RunInfo = { sessionId: "c1", sessionPath: "/s", parentSessionId: "p", parentToolCallId: "t", profile: "x", description: "d", task: "x", runInBackground: false, status: "completed", createdAt: "", result: "Did it", worktreePath: "/r-worktrees/b", worktreeBranch: "b" };
  assert.equal(finalText({ ...run, worktreeExists: false }), "Subagent c1 completed.\n\nIts worktree was removed; branch b keeps any commits it made.\n\nDid it");
  const dirty = "Worktree retained at /r-worktrees/b: fatal: '/r-worktrees/b' contains modified or untracked files, use --force to delete it";
  assert.equal(finalText({ ...run, status: "aborted", worktreeExists: true, worktreeCleanupError: dirty }), "Subagent c1 was stopped.\n\nIts worktree was kept at /r-worktrees/b (branch b) because it still has uncommitted or untracked files.");
  assert.equal(finalText({ ...run, worktreeExists: true, result: "" }), "Subagent c1 completed without text output.\n\nIts worktree is still at /r-worktrees/b (branch b).");
  assert.equal(finalText(run), "Subagent c1 completed.\n\nDid it", "a result recorded without worktreeExists says nothing");
});
