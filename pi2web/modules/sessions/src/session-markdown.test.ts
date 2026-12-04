import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionEntry } from "@pi2web/session-files";
import { TRANSCRIPT_MESSAGE_LIMIT, transcriptMarkdown } from "./session-markdown.ts";

const message = (id: string, parentId: string | null, role: string, content: unknown): SessionEntry => ({ type: "message", id, parentId, message: { role, content } });

test("the transcript shows the user and assistant text of the active branch, tool calls by name", () => {
  const entries = [
    message("a", null, "user", "Hi"),
    message("b", "a", "assistant", [{ type: "text", text: "Hello" }, { type: "toolCall", name: "read" }]),
    message("c", "b", "toolResult", [{ type: "text", text: "file contents" }]),
    message("d", "b", "user", "other branch"),
  ];
  const out = transcriptMarkdown(entries, "b", { full: false });
  assert.equal(out.markdown, "## User\n\nHi\n\n## Assistant\n\nHello\n\n_Tool: read_");
  assert.equal(out.messageCount, 2);
  assert.equal(out.omittedMessages, 0);
});

test("without `full` only the latest messages are written; the count says how many were left out", () => {
  const entries: SessionEntry[] = [];
  let parent: string | null = null;
  for (let i = 1; i <= TRANSCRIPT_MESSAGE_LIMIT + 5; i++) {
    const id = `m${i}`;
    entries.push(message(id, parent, i % 2 ? "user" : "assistant", `message ${i}`));
    parent = id;
  }
  const short = transcriptMarkdown(entries, parent, { full: false });
  assert.equal(short.omittedMessages, 5);
  assert.equal(short.messageCount, TRANSCRIPT_MESSAGE_LIMIT + 5);
  assert.ok(short.markdown.startsWith("## Assistant\n\nmessage 6"));
  assert.ok(short.markdown.endsWith(`message ${TRANSCRIPT_MESSAGE_LIMIT + 5}`));
  const full = transcriptMarkdown(entries, parent, { full: true });
  assert.equal(full.omittedMessages, 0);
  assert.ok(full.markdown.startsWith("## User\n\nmessage 1"));
});
