// From Pi Web's lib/apply-patch.test.mjs (MIT, Copyright (c) 2026 agegr), plus the written-paths rule.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPatchResultHasFailures, applyPatchWrittenPaths, extractApplyPatchPaths, getApplyPatchAppliedFiles, getApplyPatchInputText } from "./apply-patch-paths.ts";

const PATCH = ["*** Begin Patch", "*** Add File: src/a.ts", "+hello", "*** Update File: old.ts", "*** Move to: renamed.ts", "-x", "+y", "*** Delete File: gone.ts", "*** End Patch"].join("\n");

test("extractApplyPatchPaths lists every file operation in order, deduped", () => {
  const patch = ["*** Begin Patch", "*** Add File: a.ts", "+x", "*** Update File: b.ts", "-y", "+z", "*** Delete File: a.ts", "*** End Patch"].join("\n");
  assert.deepEqual(extractApplyPatchPaths(patch), ["a.ts", "b.ts"]);
});

test("getApplyPatchInputText prefers the structured input field", () => {
  assert.equal(getApplyPatchInputText({ input: "patch" }, '{"input": "raw'), "patch");
  assert.equal(getApplyPatchInputText(undefined, "raw"), "raw");
  assert.equal(getApplyPatchInputText(null), "");
});

test("applyPatchResultHasFailures reads the extension's returned failure list", () => {
  assert.equal(applyPatchResultHasFailures(undefined), false);
  assert.equal(applyPatchResultHasFailures({ preview: {} }), false);
  assert.equal(applyPatchResultHasFailures({ result: { failures: [] } }), false);
  assert.equal(applyPatchResultHasFailures({ result: { failures: [{ filePath: "a.ts" }] } }), true);
});

test("getApplyPatchAppliedFiles returns landed paths or null when absent", () => {
  assert.equal(getApplyPatchAppliedFiles(undefined), null);
  assert.equal(getApplyPatchAppliedFiles({ preview: {} }), null);
  assert.deepEqual(getApplyPatchAppliedFiles({ result: { appliedFiles: ["a.ts", ""] } }), ["a.ts"]);
  assert.deepEqual(getApplyPatchAppliedFiles({ result: { appliedFiles: [] } }), []);
});

test("applyPatchWrittenPaths: applied files without deletes, nothing after a failure, else the preview, else the document", () => {
  const input = { input: PATCH };
  assert.deepEqual(applyPatchWrittenPaths(input, { result: { appliedFiles: ["src/a.ts", "renamed.ts", "gone.ts"], failures: [] } }), ["src/a.ts", "renamed.ts"]);
  assert.deepEqual(applyPatchWrittenPaths(input, { result: { appliedFiles: [], failures: [{ filePath: "src/a.ts" }] } }), []);
  assert.deepEqual(applyPatchWrittenPaths(input, { result: { failures: [{ filePath: "src/a.ts" }] } }), []);
  const preview = { files: [{ filePath: "src/a.ts", operation: "add", diff: "+  1 hello" }, { filePath: "old.ts", movePath: "moved.ts", operation: "update" }, { filePath: "gone.ts", operation: "delete" }] };
  assert.deepEqual(applyPatchWrittenPaths(input, { preview }), ["src/a.ts", "moved.ts"]);
  assert.deepEqual(applyPatchWrittenPaths(input, undefined), ["src/a.ts", "renamed.ts"]);
  assert.deepEqual(applyPatchWrittenPaths({}, undefined), []);
});
