// The automatic title's text (from Pi Web's session-title tests): what the
// model is asked, how its answer becomes a title, and pi's events read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerText, messageText, parseGeneratedTitle, titleInput } from "./session-title.ts";

test("cleans common session title response wrappers", () => {
  assert.equal(parseGeneratedTitle("标题：修复 SSE 重连。"), "修复 SSE 重连");
  assert.equal(parseGeneratedTitle('```json\n{"title":"整理 Session 文件夹"}\n```'), "整理 Session 文件夹");
  assert.equal(parseGeneratedTitle('"Improve worktree session grouping"'), "Improve worktree session grouping");
  assert.equal(parseGeneratedTitle("Titel: „Wasserkocher finden“"), "Wasserkocher finden");
});

test("reads the title from a fence's body whatever its info string", () => {
  for (const info of ["markdown", "md", "plaintext", "txt", "Markdown"]) {
    assert.equal(parseGeneratedTitle(`\`\`\`${info}\nFix the SSE reconnect race\n\`\`\``), "Fix the SSE reconnect race", info);
  }
  assert.equal(parseGeneratedTitle("```\nFix the SSE reconnect race\n```"), "Fix the SSE reconnect race");
  assert.equal(parseGeneratedTitle("```text\r\nFix the SSE reconnect race\r\n```"), "Fix the SSE reconnect race");
  // A fence on one line has no info string: its words are the title.
  assert.equal(parseGeneratedTitle("```Fix the SSE reconnect race```"), "Fix the SSE reconnect race");
  assert.equal(parseGeneratedTitle('```json {"title":"Fix the SSE reconnect race"}```'), "Fix the SSE reconnect race");
});

test("no usable title: nothing; one too long is cut, controls removed", () => {
  assert.equal(parseGeneratedTitle("```\n---\n```"), undefined);
  assert.equal(parseGeneratedTitle(""), undefined);
  assert.equal(Array.from(parseGeneratedTitle("ü".repeat(200)) ?? "").length, 80);
  assert.equal(parseGeneratedTitle("a\u0007b\u2028c"), "ab c", "a line separator is a space, a bell nothing");
});

test("the model reads the first message, bounded, with an image as a placeholder", () => {
  assert.equal(messageText([{ type: "image", data: "abc", mimeType: "image/png" }]), "[image]");
  assert.equal(messageText([{ type: "text", text: "look" }, { type: "image" }, { type: "image" }]), "look\n[image] ×2");
  assert.equal(messageText("  hi  "), "hi");
  assert.equal(messageText(42), "");
  const input = titleInput("x".repeat(2000));
  assert.match(input, /^User: x{800}…\n\n/);
  assert.match(input, /Return only the title/);
});

test("the answer is the last assistant message's text; an error or abort gives none", () => {
  const end = (message: object) => ({ type: "message_end", message });
  assert.equal(answerText([end({ role: "user", content: "q" }), end({ role: "assistant", stopReason: "stop", content: [{ type: "thinking", thinking: "t" }, { type: "text", text: "Title" }] })]), "Title");
  assert.equal(answerText([end({ role: "assistant", stopReason: "error", content: [] })]), undefined);
  assert.equal(answerText([end({ role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "x" }] })]), undefined);
  assert.equal(answerText([{ type: "agent_end" }]), undefined);
});
