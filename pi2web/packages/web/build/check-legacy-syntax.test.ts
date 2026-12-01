import assert from "node:assert/strict";
import { it } from "node:test";
import { legacySyntaxProblems } from "./check-legacy-syntax.ts";

it("reports lookbehind literals and class static blocks", () => {
  const problems = legacySyntaxProblems("a.js", "const r = /(?<=a)b/; class C { static { init(); } }");
  assert.deepEqual(problems.map((p) => p.problem.split(" ")[0]), ["RegExp", "class"]);
});

it("allows lookbehinds built at runtime and named groups", () => {
  const source = 'let r; try { r = new RegExp("(?<=a)b"); } catch { r = /b/; } const n = /(?<name>x)/; const s = "(?<!x)";';
  assert.deepEqual(legacySyntaxProblems("b.js", source), []);
});
