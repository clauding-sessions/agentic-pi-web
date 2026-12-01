import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { countLines, overBudget, tightenBaseline } from "./loc-budget.ts";

test("countLines ignores the final newline", () => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("a"), 1);
  assert.equal(countLines("a\nb\n"), 2);
});

test("overBudget reports long source files and skips tests and translation catalogs", () => {
  const root = mkdtempSync(join(tmpdir(), "loc-"));
  mkdirSync(join(root, "packages/x/src"), { recursive: true });
  writeFileSync(join(root, "packages/x/src/ok.ts"), "a\n".repeat(3));
  writeFileSync(join(root, "packages/x/src/long.ts"), "a\n".repeat(5));
  writeFileSync(join(root, "packages/x/src/long.test.ts"), "a\n".repeat(9));
  mkdirSync(join(root, "packages/x/src/i18n/messages"), { recursive: true });
  writeFileSync(join(root, "packages/x/src/i18n/messages/en.ts"), "a\n".repeat(9));
  assert.deepEqual(overBudget(root, 4, {}), [{ file: "packages/x/src/long.ts", lines: 5, limit: 4 }]);
});

test("a baseline entry lets a file keep its length but not grow", () => {
  const root = mkdtempSync(join(tmpdir(), "loc-"));
  mkdirSync(join(root, "packages/web/src"), { recursive: true });
  writeFileSync(join(root, "packages/web/src/big.tsx"), "a\n".repeat(6));
  assert.deepEqual(overBudget(root, 4, { "packages/web/src/big.tsx": 6 }), []);
  assert.deepEqual(overBudget(root, 4, { "packages/web/src/big.tsx": 5 }), [{ file: "packages/web/src/big.tsx", lines: 6, limit: 5 }]);
});

test("tightenBaseline lowers entries and drops files that fit or are gone", () => {
  const root = mkdtempSync(join(tmpdir(), "loc-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/shrunk.ts"), "a\n".repeat(6));
  writeFileSync(join(root, "src/fits.ts"), "a\n".repeat(3));
  const baseline = { "src/shrunk.ts": 9, "src/fits.ts": 8, "src/gone.ts": 7 };
  assert.deepEqual(tightenBaseline(root, 4, baseline), { "src/shrunk.ts": 6 });
});
