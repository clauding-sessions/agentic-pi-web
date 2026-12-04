// Old Safari (iOS 16.2): the workflow area's client code and the packages it pulls in (React Flow
// and its dependencies) must hold no RegExp lookbehind, which the build cannot lower, and no class
// `static {}` block (09-ui.md §13). Vite lowers static blocks and build/check-legacy-syntax.ts checks
// the built chunks; this test names the source file before a build.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function files(dir, extensions) {
  const result = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) result.push(...files(path, extensions));
    else if (extensions.some((extension) => path.endsWith(extension)) && !path.endsWith(".test.mjs")) result.push(path);
  }
  return result;
}

/** Node's lookup: the nearest node_modules/<name> from `from` upwards (exports maps hide package.json). */
function packageDir(name, from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    if (dir === dirname(dir)) throw new Error(`${name} not found from ${from}`);
  }
}

/** The package and, recursively, its runtime dependencies, as package directories. */
function packageTree(name, from = root, seen = new Map()) {
  if (seen.has(name)) return seen;
  const dir = packageDir(name, from);
  seen.set(name, dir);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    if (dependency.startsWith("@types/")) continue;
    packageTree(dependency, dir, seen);
  }
  return seen;
}

const LOOKBEHIND = /\(\?<[=!]/;
const STATIC_BLOCK = /\bstatic\s*\{/;

test("React Flow and its dependencies parse in Safari 16.2", () => {
  const packages = packageTree("@xyflow/react");
  assert.ok(packages.has("@xyflow/system") && packages.has("d3-zoom"), "the dependency walk found React Flow's tree");
  const offenders = [];
  for (const [name, dir] of packages) {
    if (name === "react" || name === "react-dom") continue;
    for (const file of files(dir, [".js", ".mjs", ".cjs"])) {
      const text = readFileSync(file, "utf8");
      if (LOOKBEHIND.test(text)) offenders.push(`${file}: lookbehind`);
      if (STATIC_BLOCK.test(text)) offenders.push(`${file}: static block`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the workflow area's own client code has no RegExp lookbehind", () => {
  const sources = [
    ...files(join(root, "components/workflows"), [".ts", ".tsx"]),
    ...files(join(root, "lib/workflows/client"), [".ts"]),
    ...files(join(root, "app/workflows"), [".ts", ".tsx"]),
  ];
  assert.ok(sources.length > 10);
  assert.deepEqual(sources.filter((file) => LOOKBEHIND.test(readFileSync(file, "utf8"))), []);
});
