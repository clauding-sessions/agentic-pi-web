// S8: every dependency of the workspace is pinned to one exact version, so an
// install resolves what was reviewed (the lockfile pins the rest).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;

function manifests(): string[] {
  const dirs = ["packages", "modules", "workflow-plugins", join("packages", "workflow-sdk", "examples")].flatMap((parent) =>
    readdirSync(join(ROOT, parent), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(parent, entry.name)),
  );
  return [".", ...dirs].map((dir) => join(dir, "package.json")).filter((file) => existsSync(join(ROOT, file)));
}

test("every package.json names exact versions only", () => {
  const loose: string[] = [];
  for (const file of manifests()) {
    const manifest = JSON.parse(readFileSync(join(ROOT, file), "utf8")) as Partial<Record<(typeof FIELDS)[number], Record<string, string>>>;
    for (const field of FIELDS) {
      for (const [name, range] of Object.entries(manifest[field] ?? {})) if (!EXACT.test(range)) loose.push(`${file} ${field} ${name}@${range}`);
    }
  }
  assert.ok(manifests().length > 20);
  assert.deepEqual(loose, []);
});
