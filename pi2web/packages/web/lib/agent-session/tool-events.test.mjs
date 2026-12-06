import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { liveToolResult, withToolEnded, withToolProgress, withToolResult, withToolStarted } = await jiti.import("./tool-events.ts");
const { CODEMODE_TOOL_NAME } = await jiti.import("@/lib/tools/codemode-view");

test("a started call joins the running ones once, from any other phase", () => {
  const first = withToolStarted({ kind: "waiting_model" }, "t1", "read");
  assert.deepEqual(first, { kind: "running_tools", tools: [{ id: "t1", name: "read" }] });
  const second = withToolStarted(first, "t2", "bash");
  assert.deepEqual(withToolStarted(second, "t1", "read"), second);
  assert.deepEqual(second.tools.map((t) => t.id), ["t1", "t2"]);
});

test("progress moves the call to the end and keeps its name and last progress when none comes", () => {
  const running = withToolStarted(withToolStarted(null, "t1", "bash"), "t2", "read");
  const progressed = withToolProgress(running, "t1", "", "50%");
  assert.deepEqual(progressed.tools, [{ id: "t2", name: "read" }, { id: "t1", name: "bash", progress: "50%" }]);
  assert.deepEqual(withToolProgress(progressed, "t1", "", null).tools.at(-1), { id: "t1", name: "bash", progress: "50%" });
  assert.deepEqual(withToolProgress(null, "t3", "", null).tools, [{ id: "t3", name: "tool", progress: undefined }]);
});

test("the last call to end leaves the model next; other phases stay", () => {
  const running = withToolStarted(withToolStarted(null, "t1", "bash"), "t2", "read");
  assert.deepEqual(withToolEnded(running, "t1"), { kind: "running_tools", tools: [{ id: "t2", name: "read" }] });
  assert.deepEqual(withToolEnded(withToolEnded(running, "t1"), "t2"), { kind: "waiting_model" });
  const other = { kind: "waiting_model" };
  assert.equal(withToolEnded(other, "t1"), other);
});

test("live results come from shells and codemode with array content only", () => {
  const partial = { content: [{ type: "text", text: "out" }], isError: false, details: { x: 1 } };
  for (const name of ["bash", "powershell", CODEMODE_TOOL_NAME]) {
    assert.deepEqual(liveToolResult("t1", name, partial), {
      role: "toolResult", toolCallId: "t1", toolName: name, content: partial.content, isError: false, details: { x: 1 },
    });
  }
  assert.equal(liveToolResult("t1", "read", partial), undefined);
  assert.equal(liveToolResult("t1", "bash", { content: "text" }), undefined);
  assert.equal(liveToolResult("t1", "bash", undefined), undefined);
});

test("withToolResult sets or removes the call's result and keeps the map when nothing changes", () => {
  const empty = new Map();
  assert.equal(withToolResult(empty, "t1", undefined), empty);
  const result = { role: "toolResult", toolCallId: "t1", toolName: "bash", content: [] };
  const withResult = withToolResult(empty, "t1", result);
  assert.notEqual(withResult, empty);
  assert.equal(withResult.get("t1"), result);
  assert.equal(empty.size, 0);
  const removed = withToolResult(withResult, "t1", undefined);
  assert.equal(removed.has("t1"), false);
  assert.equal(withResult.has("t1"), true);
});
