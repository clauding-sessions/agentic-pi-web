import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkModuleFile, checkWebFile, importsOf, tightenBaseline, violations } from "./architecture.ts";

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "arch-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

test("the source follows docs/architecture.md, or no worse than the baseline", () => {
  const found = violations(process.cwd());
  assert.deepEqual(found, [], found.map((v) => `${v.file}: ${v.rule} ${v.count} (allowed ${v.allowed})`).join("\n"));
});

test("importsOf finds static, re-exported and dynamic imports with their names", () => {
  const text = 'import { fail, type App, readJson as rj } from "@pi2web/server";\nexport { x } from "./x.ts";\nimport type { Y } from "./y.ts";\nconst z = await import("./z.ts");';
  assert.deepEqual(importsOf(text), [
    { specifier: "@pi2web/server", names: ["fail", "App", "readJson"], typeOnly: false },
    { specifier: "./x.ts", names: ["x"], typeOnly: false },
    { specifier: "./y.ts", names: [], typeOnly: true },
    { specifier: "./z.ts", names: [], typeOnly: false },
  ]);
});

test("only controllers speak HTTP, and they leave files and processes to services", () => {
  const http = 'import { readJson, type App } from "@pi2web/server";\nimport { HTTPException } from "hono/http-exception";';
  assert.deepEqual(checkModuleFile("modules/m/src/controllers/a-routes.ts", http), {});
  assert.deepEqual(checkModuleFile("modules/m/src/services/a.ts", http), { "http-outside-controller": 2 });
  assert.deepEqual(checkModuleFile("modules/m/src/services/a.ts", 'import { ServiceError, type App } from "@pi2web/server";'), {});
  assert.deepEqual(checkModuleFile("modules/m/src/controllers/a-routes.ts", 'import { stat } from "node:fs/promises";'), { "controller-io": 1 });
  assert.deepEqual(checkModuleFile("modules/m/src/controllers/a-routes.ts", 'import type { Stats } from "node:fs";\nimport { type FileHandle } from "node:fs/promises";'), {});
});

test("layers import downward only, and modules never import each other", () => {
  assert.deepEqual(checkModuleFile("modules/m/src/models/a.ts", 'import { b } from "../services/b.ts";'), { "upward-import": 1 });
  assert.deepEqual(checkModuleFile("modules/m/src/services/a.ts", 'import { b } from "../controllers/b-routes.ts";'), { "upward-import": 1 });
  assert.deepEqual(checkModuleFile("modules/m/src/services/a.ts", 'import { b } from "../models/b.ts";'), {});
  assert.deepEqual(checkModuleFile("modules/m/src/services/a.ts", 'import { x } from "@pi2web/module-other";'), { "cross-module": 1 });
});

test("a module file lives in a layer folder, index.ts or test-support.ts", () => {
  assert.deepEqual(checkModuleFile("modules/m/src/index.ts", ""), {});
  assert.deepEqual(checkModuleFile("modules/m/src/test-support.ts", ""), {});
  assert.deepEqual(checkModuleFile("modules/m/src/helpers.ts", ""), { "module-layout": 1 });
  assert.deepEqual(checkModuleFile("modules/m/src/utils/helpers.ts", ""), { "module-layout": 1 });
});

test("web code leaves every request to the API layer", () => {
  const text = [
    'await fetch("/api/x");',
    'const s = new EventSource("/api/y");',
    "const x = new XMLHttpRequest(); navigator.sendBeacon(u); window.fetch(u);",
    "prefetch(a); api.fetch(b); options.fetch(c);",
    "// fetch(d) in a comment /* new EventSource(e) */",
    'const text = "// not a comment"; fetch(f);',
  ].join("\n");
  for (const file of ["packages/web/components/A.tsx", "packages/web/hooks/useA.ts", "packages/web/lib/model.ts", "packages/web/app/pages/P.tsx"]) {
    assert.deepEqual(checkWebFile(file, text), { "web-fetch": 6 }, file);
  }
  assert.deepEqual(checkWebFile("packages/web/lib/api/a.ts", text), {});
  assert.deepEqual(checkWebFile("packages/web/lib/workflows/client/api.ts", text), {});
  assert.deepEqual(checkWebFile("packages/web/build/script.ts", text), {});
});

test("a baseline entry allows its count, never more, and shrinks to what is left", () => {
  const root = tree({ "modules/m/src/helpers.ts": "", "modules/m/src/services/a.ts": 'import { fail } from "@pi2web/server";' });
  assert.deepEqual(violations(root, { "modules/m/src/helpers.ts": { "module-layout": 1 }, "modules/m/src/services/a.ts": { "http-outside-controller": 1 } }), []);
  assert.equal(violations(root, {}).length, 2);
  const baseline = { "modules/m/src/helpers.ts": { "module-layout": 1 }, "modules/m/src/gone.ts": { "module-layout": 1 }, "modules/m/src/services/a.ts": { "http-outside-controller": 3 } };
  assert.deepEqual(tightenBaseline(root, baseline), { "modules/m/src/helpers.ts": { "module-layout": 1 }, "modules/m/src/services/a.ts": { "http-outside-controller": 1 } });
});
