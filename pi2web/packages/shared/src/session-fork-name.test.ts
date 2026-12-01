// The sidebar Fork's naming rules (from Pi Web's lib/session-fork.test.mjs; the
// copy itself is pi's now, tested in modules/sessions).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FORK_NAME_BASE_MAX,
  forkSessionName,
  sessionDisplayTitle,
  shortenToCodePoints,
  splitBeforeForkSuffix,
  splitForkSuffix,
} from "./session-fork-name.ts";

test("a long title is shortened by code points: a name, not a whole first message", () => {
  const emoji = forkSessionName("😀".repeat(60), "3f9a", false);
  assert.equal(emoji, `${"😀".repeat(FORK_NAME_BASE_MAX - 1)}… · 3f9a`, "no surrogate pair is split");
  // Cut at 39 code points, the trailing space dropped before the ellipsis.
  const long = "Investigate why the status bar command buttons vanish after reload";
  assert.equal(forkSessionName(long, "3f9a", false), "Investigate why the status bar command… · 3f9a");
  assert.equal(forkSessionName("x".repeat(FORK_NAME_BASE_MAX), "3f9a", false), `${"x".repeat(FORK_NAME_BASE_MAX)} · 3f9a`, "a title that fits is kept whole");
  assert.equal(shortenToCodePoints("a😀b😀c", 4), "a😀b…");
  assert.equal(forkSessionName("two\n  lines", "3f9a", false), "two lines · 3f9a");
});

test("a fork of a fork replaces the earlier suffix instead of stacking another", () => {
  assert.equal(forkSessionName("question · 1a2b", "3f9a", true), "question · 3f9a");
  // Shortened once: a fork of the copy keeps the same base.
  const first = forkSessionName("y".repeat(80), "1a2b", false);
  assert.equal(forkSessionName(first, "3f9a", true).slice(0, -4), first.slice(0, -4));
  // Only a fork's title can carry a Fork's suffix: a name its user gave keeps it.
  assert.equal(forkSessionName("Weekly sync · 2024", "3f9a", false), "Weekly sync · 2024 · 3f9a");
  assert.equal(forkSessionName("Weekly sync · 2024", "3f9a", true), "Weekly sync · 3f9a");
  assert.equal(forkSessionName("Plan · beta", "3f9a", true), "Plan · beta · 3f9a", "not hex: not a Fork's suffix");
});

test("the source's title: its name, else its first message (a skill as its command), else its id", () => {
  const row = (id: string, rest: { name?: string; firstMessage?: string }) => ({ id, firstMessage: "(no messages)", ...rest });
  const skill = '<skill name="review" location="/skills/review/SKILL.md">\nReferences are relative to /skills/review.\n\nbody\n</skill>\n\nthe diff';
  assert.equal(sessionDisplayTitle(row("a", { name: "Named" })), "Named");
  assert.equal(sessionDisplayTitle(row("b", { firstMessage: "first question" })), "first question");
  assert.equal(sessionDisplayTitle(row("c", { firstMessage: skill })), "/skill:review the diff");
  assert.equal(sessionDisplayTitle(row("abcdefghijklmnop", { firstMessage: "" })), "abcdefghijkl");
});

test("the row and the toast split the suffix off", () => {
  assert.deepEqual(splitForkSuffix("PR#1030 状态栏命令按钮 · 3f9a"), { base: "PR#1030 状态栏命令按钮", suffix: " · 3f9a" });
  assert.deepEqual(splitForkSuffix("Weekly sync · 2024 · 3f9a"), { base: "Weekly sync · 2024", suffix: " · 3f9a" });
  assert.equal(splitForkSuffix("Plan · beta"), null, "not hex");
  assert.equal(splitForkSuffix("Plan · 3F9A"), null, "a Fork's digits are lowercase");
  assert.equal(splitForkSuffix(" · 3f9a"), null, "nothing before it");
  assert.equal(splitForkSuffix("x"), null);
  assert.deepEqual(splitBeforeForkSuffix("已分叉「PR#1030 状态栏命令按钮 · 3f9a」", "PR#1030 状态栏命令按钮 · 3f9a"), { head: "已分叉「PR#1030 状态栏命令按钮", tail: " · 3f9a」" });
  assert.deepEqual(splitBeforeForkSuffix("Forked “Weekly sync · 2024 · 3f9a”", "Weekly sync · 2024 · 3f9a"), { head: "Forked “Weekly sync · 2024", tail: " · 3f9a”" });
  assert.equal(splitBeforeForkSuffix("Forked “(no messages)”", "(no messages)"), null, "an unnamed copy has no suffix");
  assert.equal(splitBeforeForkSuffix("Forked “x”", "y · 3f9a"), null, "a message without the name");
});
