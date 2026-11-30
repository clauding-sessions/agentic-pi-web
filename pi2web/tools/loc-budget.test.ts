import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { countLines, overBudget } from "./loc-budget.ts";

test("countLines ignores the final newline", () => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("a"), 1);
  assert.equal(countLines("a\nb\n"), 2);
});

test("overBudget reports long source files and skips tests", () => {
  const root = mkdtempSync(join(tmpdir(), "loc-"));
  mkdirSync(join(root, "packages/x/src"), { recursive: true });
  writeFileSync(join(root, "packages/x/src/ok.ts"), "a\n".repeat(3));
  writeFileSync(join(root, "packages/x/src/long.ts"), "a\n".repeat(5));
  writeFileSync(join(root, "packages/x/src/long.test.ts"), "a\n".repeat(9));
  assert.deepEqual(overBudget(root, 4), [{ file: "packages/x/src/long.ts", lines: 5 }]);
});
