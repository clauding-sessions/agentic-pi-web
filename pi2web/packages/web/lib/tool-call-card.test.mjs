import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// A tool card's model: what its header, input and result show.

const jiti = createJiti(import.meta.url, { interopDefault: true, tsconfigPaths: true });
const { getWrittenFileText, patchLineKind, singlePatchPath, toolCallCard, toolCallPreview } = await jiti.import("./tool-call-card.ts");

const call = (toolName, input, extra = {}) => ({ type: "toolCall", toolCallId: "c1", toolName, input, ...extra });
const result = (content, extra = {}) => ({ role: "toolResult", toolCallId: "c1", toolName: "x", content, isError: false, ...extra });

test("a write shows its file's text when it has no argument the view would hide", () => {
  assert.equal(getWrittenFileText(call("write", { path: "a.txt", content: "hello" })), "hello");
  assert.equal(getWrittenFileText(call("write", { path: "a.txt", content: "hello", mode: "append" })), null);
  assert.equal(getWrittenFileText(call("write", { path: "a.txt", content: "" })), null);
  assert.equal(getWrittenFileText(call("write", { path: "a.txt", content: "x" }, { rawInput: "{\"path\"" })), null);
});

test("an empty result and pi's \"(no output)\" both read as empty", () => {
  assert.equal(toolCallCard(call("bash", { command: "true" }), result([{ type: "text", text: "(no output)" }])).resultIsEmpty, true);
  assert.equal(toolCallCard(call("bash", { command: "true" }), result([])).resultIsEmpty, true);
  assert.equal(toolCallCard(call("bash", { command: "echo" }), result([{ type: "text", text: "hi" }])).resultIsEmpty, false);
  assert.equal(toolCallCard(call("bash", { command: "echo" }), undefined).resultIsEmpty, false);
});

test("a result's patch becomes its diff, and a failed result has none", () => {
  const patch = "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n";
  assert.deepEqual(toolCallCard(call("edit", { path: "x.ts" }), result([], { details: { diff: patch } })).resultDiff, { text: patch });
  assert.equal(toolCallCard(call("edit", { path: "x.ts" }), result([], { details: { diff: patch }, isError: true })).resultDiff, null);
  assert.equal(singlePatchPath(patch), "b/x.ts");
});

test("a codemode script counts its calls and is running while its result has none of its own text", () => {
  const block = call("codemode", { code: "// @options: x\nawait read()" });
  const running = toolCallCard(block, result([], { details: { calls: [{ name: "read" }], omittedCalls: 2 } }));
  assert.equal(running.codemodeRunning, true);
  assert.equal(running.codemodeCallCount, 3);
  assert.equal(toolCallPreview(block, running, null), "await read()");
});

test("a streaming call is labelled as being generated, not previewed", () => {
  const card = toolCallCard(call("bash", {}, { rawInput: "{\"comm" }), undefined);
  assert.equal(card.streamingInput, true);
  assert.equal(card.inputText, "{\"comm");
});

test("colours a patch's text by what each line starts with", () => {
  assert.deepEqual(["@@ -1 +1 @@", "+a", "+++ b/x", "-b", "--- a/x", " c"].map(patchLineKind), ["hunk", "added", "context", "removed", "context", "context"]);
});
