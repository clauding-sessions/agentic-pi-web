// The shared package ends up in the browser bundle: it may import nothing but
// its own files, so no server code, path or secret can reach the page (PLAN.md §7 E1).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

test("shared sources import only each other", () => {
  const dir = new URL(".", import.meta.url);
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))) {
    const source = readFileSync(new URL(name, dir), "utf8");
    for (const [, from] of source.matchAll(/(?:import|export)[^;]*?from\s+"([^"]+)"/g)) {
      assert.match(from ?? "", /^\.\/[\w.-]+\.ts$/, `${name} imports ${from}`);
    }
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\bprocess\.|\brequire\(|import\.meta|\bfetch\(/, `${name} reaches outside the page`);
  }
});
