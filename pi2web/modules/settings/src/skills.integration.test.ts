// Settings › Skills against the real system pi: the skills pi loads for a
// folder (project ones only when pi trusts it), the model-invocation switch on
// listed files only, a skill's documents inside its folder only.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { createSettingsModule } from "./index.ts";

function skill(dir: string, name: string, extra = "") {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: The ${name} skill\n${extra}---\n# ${name}\nSee [notes](notes.md).\n`);
}

async function setup(t: { after(fn: () => unknown): void }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-skills-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agentDir = join(home, "agent");
  skill(join(agentDir, "skills", "global-one"), "global-one");
  writeFileSync(join(agentDir, "skills", "global-one", "notes.md"), "# Notes\n");
  writeFileSync(join(home, "secret.md"), "# secret\n");
  symlinkSync(join(home, "secret.md"), join(agentDir, "skills", "global-one", "leak.md"));
  const project = join(home, "project");
  skill(join(project, ".pi", "skills", "project-one"), "project-one", "disable-model-invocation: true\n");
  await ChosenFolders.at(join(home, ".p2w-state")).add(project);
  const { call } = realPiTestApp(t, [createSettingsModule()], home, agentDir);
  const json = async (res: Response | Promise<Response>) => {
    const r = await res;
    return { status: r.status, body: (await r.json()) as any };
  };
  return { home, agentDir, project, call, json };
}

test("real pi: the skills of a folder, project ones once pi trusts it", { skip, timeout: 90_000 }, async (t) => {
  const { agentDir, project, call, json } = await setup(t);
  const cwd = encodeURIComponent(project);
  const untrusted = await json(call(`/api/skills?cwd=${cwd}`));
  assert.equal(untrusted.status, 200);
  assert.deepEqual(untrusted.body.skills.map((s: any) => s.name), ["global-one"]);
  assert.equal(untrusted.body.projectResourcesLoaded, false);
  const global = untrusted.body.skills[0];
  assert.deepEqual([global.description, global.filePath, global.disableModelInvocation, global.sourceInfo.scope], ["The global-one skill", join(agentDir, "skills", "global-one", "SKILL.md"), false, "user"]);

  writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ [project]: true }));
  const trusted = await json(call(`/api/skills?cwd=${cwd}`));
  assert.deepEqual(trusted.body.skills.map((s: any) => [s.name, s.disableModelInvocation, s.sourceInfo.scope]).sort(), [["global-one", false, "user"], ["project-one", true, "project"]]);
});

test("real pi: the switch edits listed skill files only; documents stay in the skill's folder", { skip, timeout: 90_000 }, async (t) => {
  const { home, agentDir, project, call, json } = await setup(t);
  const file = join(agentDir, "skills", "global-one", "SKILL.md");
  // Nothing listed yet: the route knows no skill file.
  assert.equal((await call("/api/skills", { filePath: file, disableModelInvocation: true }, "PATCH")).status, 403);
  const cwd = encodeURIComponent(project);
  await call(`/api/skills?cwd=${cwd}`);
  assert.deepEqual(await json(call("/api/skills", { filePath: file, disableModelInvocation: true }, "PATCH")), { status: 200, body: { success: true } });
  assert.match(readFileSync(file, "utf8"), /^---\ndisable-model-invocation: true\nname: global-one\n/);
  assert.equal((await json(call(`/api/skills?cwd=${cwd}`))).body.skills[0].disableModelInvocation, true);
  const batch = await json(call("/api/skills", { filePaths: [file, join(home, "secret.md")], disableModelInvocation: false }, "PATCH"));
  assert.deepEqual(batch.body.results, [{ filePath: file }, { filePath: join(home, "secret.md"), error: "Not a listed skill" }]);

  const content = (q: string) => json(call(`/api/skills/content?cwd=${cwd}&filePath=${encodeURIComponent(file)}${q}`));
  assert.match((await content("")).body.content, /# global-one/);
  assert.equal((await content("&document=notes.md")).body.content, "# Notes\n");
  assert.equal((await content("&document=../../settings.json")).status, 400);
  assert.equal((await content("&document=leak.md")).status, 403);
  assert.equal((await content("&document=SKILL.txt")).status, 415);
  assert.equal((await json(call(`/api/skills/content?cwd=${cwd}&filePath=${encodeURIComponent(join(home, "secret.md"))}`))).status, 404);
});

test("real pi: a package's skills, pi's diagnostics, a package not installed yet; check and update name installed skills only", { skip, timeout: 90_000 }, async (t) => {
  const { home, agentDir, project, call, json } = await setup(t);
  const cwd = encodeURIComponent(project);
  skill(join(home, "pkg", "skills", "from-package"), "from-package");
  mkdirSync(join(agentDir, "skills", "no-description"), { recursive: true });
  writeFileSync(join(agentDir, "skills", "no-description", "SKILL.md"), "---\nname: no-description\n---\nbody\n");
  // The control process starts before the settings name a package it would install.
  assert.equal((await call(`/api/skills?cwd=${cwd}`)).status, 200);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: ["../pkg", "npm:p2w-never-installed"] }));

  const listed = (await json(call(`/api/skills?cwd=${cwd}`))).body;
  const fromPackage = listed.skills.find((s: any) => s.name === "from-package");
  assert.deepEqual([fromPackage.filePath, fromPackage.sourceInfo], [join(home, "pkg", "skills", "from-package", "SKILL.md"), { source: "../pkg", scope: "user" }]);
  assert.ok(listed.diagnostics.some((d: any) => d.type === "warning" && /description is required/.test(d.message) && d.path === join(agentDir, "skills", "no-description", "SKILL.md")), JSON.stringify(listed.diagnostics));
  assert.ok(listed.diagnostics.some((d: any) => /package npm:p2w-never-installed is not installed/.test(d.message)), JSON.stringify(listed.diagnostics));

  assert.deepEqual((await json(call("/api/skills/check", { cwd: project }))).body, { updates: [] });
  assert.equal((await call("/api/skills/check", { cwd: project, package: "o/r@s" })).status, 400);
  assert.equal((await call("/api/skills/check", { cwd: project, package: "o/r@s", scope: "global" })).status, 404);
  assert.equal((await call("/api/skills/update", { cwd: project, package: "o/r@s", scope: "global" })).status, 404);
});
