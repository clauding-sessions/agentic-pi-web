import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CONTROLLER_MAX_LINES, checkModuleFile, checkReExports, checkWebFile, importsOf, tightenBaseline, violations } from "./architecture.ts";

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
    assert.deepEqual(checkWebFile(file, text), { "web-fetch": 6, "web-api-url": 2 }, file);
  }
  assert.deepEqual(checkWebFile("packages/web/lib/api/a.ts", text), {});
  assert.deepEqual(checkWebFile("packages/web/lib/api/workflows.ts", text), {});
  assert.deepEqual(checkWebFile("packages/web/lib/workflows/client/api.ts", text), { "web-fetch": 6, "web-api-url": 2 });
  assert.deepEqual(checkWebFile("packages/web/build/script.ts", text), {});
});

test("only the API layer names the server's routes, even without a request", () => {
  const text = 'const href = `/api/files/${path}?type=download`;\nwindow.open("/api/sessions/x/export");\n// "/api/in-a-comment"\nconst other = "/apiary";';
  assert.deepEqual(checkWebFile("packages/web/components/A.tsx", text), { "web-api-url": 2 });
  assert.deepEqual(checkWebFile("packages/web/lib/links.ts", text), { "web-api-url": 2 });
  assert.deepEqual(checkWebFile("packages/web/lib/api/files.ts", text), {});
});

test("the web model is plain TypeScript: no React, no hooks, no components, no service calls", () => {
  const react = 'import { useMemo } from "react";\nimport type { ReactNode } from "react";\nimport { Row } from "@/components/Row";\nimport { useX } from "../hooks/useX";';
  // The relative import also counts as one into another folder.
  assert.deepEqual(checkWebFile("packages/web/lib/a.ts", react), { "web-model-react": 4, "web-relative-layer": 1 });
  assert.deepEqual(checkWebFile("packages/web/lib/a.tsx", ""), { "web-model-react": 1 });
  assert.deepEqual(checkWebFile("packages/web/lib/a.ts", "export function useThing() {}\nexport const useOther = () => 1;\nexport function user() {}"), { "hook-in-lib": 2 });
  const service = 'import { readModels } from "@/lib/api/models";\nimport { type ModelsResponse, seg } from "./api/http";\nimport type { Answer } from "./api/agent";';
  assert.deepEqual(checkWebFile("packages/web/lib/a.ts", service), { "web-model-service": 2 });
  assert.deepEqual(checkWebFile("packages/web/lib/sub/b.ts", service), { "web-model-service": 1 });
  assert.deepEqual(checkWebFile("packages/web/lib/api/b.ts", service), {});
  assert.deepEqual(checkWebFile("packages/web/hooks/useA.ts", service), {});
  assert.deepEqual(checkWebFile("packages/web/components/A.tsx", service), {});
});

test("components hold views only, and hooks never reach into them", () => {
  assert.deepEqual(checkWebFile("packages/web/components/helpers.ts", ""), { "component-ts": 1 });
  assert.deepEqual(checkWebFile("packages/web/components/A.tsx", ""), {});
  const view = 'import type { Anchor } from "@/components/Menu";\nimport { Row } from "../components/Row";\nimport { x } from "@/lib/x";';
  assert.deepEqual(checkWebFile("packages/web/hooks/useA.ts", view), { "hook-imports-component": 2, "web-relative-layer": 1 });
  assert.deepEqual(checkWebFile("packages/web/components/B.tsx", view.replace("../components/Row", "./Row")), {});
});

test("a forward is a re-export outside a package's entry files", () => {
  const text = 'export * from "./a.ts";\nexport type * from "./b.ts";\nexport { c, type D } from "./c.ts";\nexport type {\n  E,\n} from "./e.ts";\n// export * from "./f.ts";\nexport { local };\nexport const g = 1;';
  assert.deepEqual(checkWebFile("packages/web/lib/a.ts", text), { "re-export": 4 });
  assert.deepEqual(checkWebFile("packages/web/hooks/useA.ts", 'export type { X } from "@/lib/x";'), { "re-export": 1 });
  const entries = new Set(["packages/p/src/index.ts"]);
  assert.deepEqual(checkReExports("packages/p/src/index.ts", text, entries), {});
  assert.deepEqual(checkReExports("packages/p/src/inner.ts", text, entries), { "re-export": 4 });
});

test("a controller stays short: its work belongs in services", () => {
  const lines = (n: number) => Array.from({ length: n }, () => "").join("\n");
  assert.deepEqual(checkModuleFile("modules/m/src/controllers/a-routes.ts", lines(CONTROLLER_MAX_LINES)), {});
  assert.deepEqual(checkModuleFile("modules/m/src/controllers/a-routes.ts", lines(CONTROLLER_MAX_LINES + 1)), { "controller-size": 1 });
  assert.deepEqual(checkModuleFile("modules/m/src/services/a.ts", lines(CONTROLLER_MAX_LINES + 1)), {});
});

test("entry files come from package.json exports, wildcards excluded", () => {
  const root = tree({
    "packages/p/package.json": JSON.stringify({ name: "p", exports: { ".": "./src/index.ts", "./extra": "./src/extra.ts", "./*": "./src/*.ts" } }),
    "packages/p/src/index.ts": 'export * from "./a.ts";',
    "packages/p/src/extra.ts": 'export { b } from "./b.ts";',
    "packages/p/src/inner.ts": 'export { b } from "./b.ts";',
  });
  assert.deepEqual(violations(root, {}).map((v) => [v.file, v.rule, v.count]), [["packages/p/src/inner.ts", "re-export", 1]]);
});

test("a baseline entry allows its count, never more, and shrinks to what is left", () => {
  const root = tree({ "modules/m/src/helpers.ts": "", "modules/m/src/services/a.ts": 'import { fail } from "@pi2web/server";' });
  assert.deepEqual(violations(root, { "modules/m/src/helpers.ts": { "module-layout": 1 }, "modules/m/src/services/a.ts": { "http-outside-controller": 1 } }), []);
  assert.equal(violations(root, {}).length, 2);
  const baseline = { "modules/m/src/helpers.ts": { "module-layout": 1 }, "modules/m/src/gone.ts": { "module-layout": 1 }, "modules/m/src/services/a.ts": { "http-outside-controller": 3 } };
  assert.deepEqual(tightenBaseline(root, baseline), { "modules/m/src/helpers.ts": { "module-layout": 1 }, "modules/m/src/services/a.ts": { "http-outside-controller": 1 } });
});

test("a web import into another top folder names the layer, not a relative path", () => {
  const text = [
    'import { a } from "../../lib/a";',
    'import type { B } from "../../hooks/useB";',
    'import { c } from "./c";',
    'import { d } from "../d";',
    'import { e } from "@/lib/e";',
  ].join("\n");
  assert.deepEqual(checkWebFile("packages/web/components/x/X.tsx", text), { "web-relative-layer": 2 });
  assert.deepEqual(checkWebFile("packages/web/lib/x.ts", 'import { s } from "../../shared/src/s";'), { "web-relative-layer": 1 });
});
