// The resolver request (resources.ts) on a stand-in for pi's SDK: the request
// checks, trust handed to pi's settings, a package's skill folder read as its
// SKILL.md, where each skill comes from, packages not installed. The real pi
// resolves in modules/settings/src/skills.integration.test.ts and plugins.integration.test.ts.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { listSkills, resolveResources, type ResourcesSdk } from "./resources.ts";

function fakeSdk(dir: string, seen: { trusted?: boolean; skillPaths?: string[]; onMissing?: string }) {
  const pkg = join(dir, "pkg");
  mkdirSync(join(pkg, "skills", "tidy"), { recursive: true });
  writeFileSync(join(pkg, "skills", "tidy", "SKILL.md"), "---\nname: tidy\n---\n");
  const own = join(dir, "agent", "skills", "mine.md");
  const sdk: ResourcesSdk = {
    VERSION: "1.8.0",
    getAgentDir: () => join(dir, "agent"),
    SettingsManager: {
      create: (_cwd, _agentDir, options) => {
        seen.trusted = options.projectTrusted;
        return {};
      },
    },
    DefaultPackageManager: class {
      async resolve(onMissing: (source: string) => Promise<"skip">) {
        seen.onMissing = await onMissing("npm:gone");
        return {
          extensions: [{ path: "builtin:mcp", enabled: false, metadata: { source: "builtin", scope: "project" as const, origin: "top-level" as const } }],
          skills: [
            { path: join(pkg, "skills", "tidy"), enabled: true, metadata: { source: "../pkg", scope: "user" as const, origin: "package" as const } },
            { path: own, enabled: true, metadata: { source: "auto", scope: "user" as const, origin: "top-level" as const } },
            { path: join(dir, "off.md"), enabled: false, metadata: { source: "local", scope: "user" as const, origin: "top-level" as const } },
          ],
          prompts: [],
          themes: [],
        };
      }
      listConfiguredPackages() {
        return [
          { source: "../pkg", scope: "user" as const, filtered: false, installedPath: pkg },
          { source: "npm:gone", scope: "user" as const, filtered: true },
        ];
      }
    },
    loadSkills: (options) => {
      seen.skillPaths = options.skillPaths;
      return {
        skills: [
          { name: "tidy", description: "", filePath: join(pkg, "skills", "tidy", "SKILL.md"), baseDir: join(pkg, "skills", "tidy"), disableModelInvocation: false },
          { name: "mine", description: "Mine", filePath: own, baseDir: join(dir, "agent", "skills"), disableModelInvocation: true, sourceInfo: { source: "local", scope: "user" } },
        ],
        diagnostics: [{ type: "warning", message: "description is required", path: join(pkg, "skills", "tidy", "SKILL.md") }],
      };
    },
  };
  return async () => sdk;
}

test("a bad request is refused before pi is asked", async () => {
  for (const params of [undefined, { cwd: "relative", trusted: true }, { cwd: "/abs" }, { cwd: "/abs", trusted: "yes" }]) {
    await assert.rejects(resolveResources(params, async () => assert.fail("pi was asked")), /Invalid resources request/);
  }
});

test("resources: trust goes to pi's settings, a missing package is skipped and named, built-ins come with their switch", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-resources-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seen: Parameters<typeof fakeSdk>[1] = {};
  const answer = await resolveResources({ cwd: dir, trusted: false }, fakeSdk(dir, seen));
  assert.equal(seen.trusted, false);
  assert.equal(seen.onMissing, "skip", "nothing is installed");
  assert.deepEqual(answer.missing, ["npm:gone"]);
  assert.deepEqual(answer.resources[0], { type: "extensions", path: "builtin:mcp", enabled: false, source: "builtin", scope: "project", origin: "top-level" });
  assert.deepEqual(answer.packages.map((p) => [p.source, p.installedPath]), [["../pkg", join(dir, "pkg")], ["npm:gone", undefined]]);
});

test("skills: a package's folder loads as its SKILL.md, each skill names where it comes from, pi's diagnostics pass through", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-resources-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seen: Parameters<typeof fakeSdk>[1] = {};
  const answer = await listSkills({ cwd: dir, trusted: true }, fakeSdk(dir, seen));
  assert.equal(seen.trusted, true);
  assert.deepEqual(seen.skillPaths, [join(dir, "pkg", "skills", "tidy", "SKILL.md"), join(dir, "agent", "skills", "mine.md")], "a switched-off skill is not loaded");
  assert.deepEqual(answer.skills.map((s) => [s.name, s.sourceInfo]), [["tidy", { source: "../pkg", scope: "user" }], ["mine", { source: "auto", scope: "user" }]]);
  assert.deepEqual(answer.diagnostics, [{ type: "warning", message: "description is required", path: join(dir, "pkg", "skills", "tidy", "SKILL.md") }]);
  assert.deepEqual(answer.missing, ["npm:gone"]);
});
