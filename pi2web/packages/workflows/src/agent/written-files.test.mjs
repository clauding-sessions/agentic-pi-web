import assert from "node:assert/strict";
import test from "node:test";
import { writtenFiles } from "./written-files.ts";

const call = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
const ok = (details) => ({ role: "toolResult", isError: false, ...(details ? { details } : {}) });

test("written files: write, edit, MCP names and apply_patch (T9.1/2), never a failed call", () => {
  const patch = ["*** Begin Patch", "*** Add File: new.ts", "+x", "*** Update File: old.ts", "*** Move to: moved.ts", "-a", "+b", "*** Delete File: gone.ts", "*** End Patch"].join("\n");
  const calls = [
    call("1", "write", { path: "a.txt" }),
    call("2", "fs.edit", { file_path: "/abs/b.txt" }),
    call("3", "apply_patch", { input: patch }),
    call("4", "write", { path: "failed.txt" }),
    call("5", "read", { path: "read.txt" }),
    call("6", "edit", { path: "a.txt" }),
  ];
  const results = new Map([["1", ok()], ["2", ok()], ["3", ok({ result: { appliedFiles: ["new.ts", "moved.ts", "gone.ts"], failures: [] } })], ["4", { isError: true }], ["5", ok()], ["6", ok()]]);
  assert.deepEqual(writtenFiles(calls, results, "/repo"), [
    { path: "/repo/a.txt", operation: "write" },
    { path: "/abs/b.txt", operation: "edit" },
    { path: "/repo/new.ts", operation: "write" },
    { path: "/repo/moved.ts", operation: "write" },
  ]);
  const failed = new Map([["3", ok({ result: { appliedFiles: [], failures: [{ filePath: "new.ts" }] } })]]);
  assert.deepEqual(writtenFiles([calls[2]], failed, "/repo"), []);
});
