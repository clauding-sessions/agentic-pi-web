// Settings › Plugins against the real system pi: a local package installed,
// listed with what it holds, switched off and on in settings.json, removed;
// project packages only in a folder pi trusts. Local packages need no network.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { createSettingsModule } from "./index.ts";

function makePackage(root: string, name: string) {
  mkdirSync(join(root, "extensions"), { recursive: true });
  mkdirSync(join(root, "skills", "hello"), { recursive: true });
  mkdirSync(join(root, "prompts"), { recursive: true });
  mkdirSync(join(root, "themes"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name, version: "1.2.3", description: `The ${name} package` }));
  writeFileSync(join(root, "extensions", "demo.ts"), "export default function () {}\n");
  writeFileSync(join(root, "skills", "hello", "SKILL.md"), "---\nname: hello\ndescription: Says hi\n---\nHi\n");
  writeFileSync(join(root, "prompts", "review.md"), "---\ndescription: Review\n---\nReview it\n");
  writeFileSync(join(root, "themes", "night.json"), "{}\n");
}

async function setup(t: { after(fn: () => unknown): void }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-plugins-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agentDir = join(home, "agent");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(join(agentDir, "extensions", "mine.ts"), "export default function () {}\n");
  const pkg = join(home, "demo-pkg");
  makePackage(pkg, "demo-pkg");
  const project = join(home, "project");
  // Project settings make pi ask for trust before it reads the folder's files.
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(project, ".pi", "settings.json"), "{}\n");
  await ChosenFolders.at(join(home, ".p2w-state")).add(project);
  const changes: string[] = [];
  const { call } = realPiTestApp(t, [createSettingsModule({ packagesChanged: () => changes.push("changed") })], home, agentDir);
  const json = async (res: Response | Promise<Response>) => {
    const r = await res;
    return { status: r.status, body: (await r.json()) as any };
  };
  return { home, agentDir, pkg, project, call, json, changes };
}

test("real pi: install a package, list what it holds, switch it off and on, remove it", { skip, timeout: 120_000 }, async (t) => {
  const { agentDir, pkg, project, call, json, changes } = await setup(t);
  const cwd = encodeURIComponent(project);
  const empty = await json(call(`/api/plugins?cwd=${cwd}`));
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.packages, []);
  assert.deepEqual(empty.body.standaloneExtensions.map((e: any) => [e.name, e.scope, e.enabled]), [["mine", "global", true]]);

  const installed = await json(call("/api/plugins", { action: "install", source: pkg, cwd: project }));
  assert.equal(installed.status, 200, JSON.stringify(installed.body));
  const [entry] = installed.body.packages;
  // pi keeps a local path relative to the settings file.
  assert.equal(entry.source, "../demo-pkg");
  assert.deepEqual([entry.scope, entry.status, entry.installedPath, entry.packageName, entry.version, entry.description], ["global", "loaded", pkg, "demo-pkg", "1.2.3", "The demo-pkg package"]);
  assert.deepEqual(entry.counts, { extensions: 1, skills: 1, prompts: 1, themes: 1 });
  assert.deepEqual(entry.resources.map((r: any) => [r.kind, r.name, r.relativePath]).sort(), [
    ["extension", "demo", "extensions/demo.ts"],
    ["prompt", "review", "prompts/review.md"],
    ["skill", "hello", "skills/hello/SKILL.md"],
    ["theme", "night", "themes/night.json"],
  ]);
  assert.deepEqual(installed.body.totals, { extensions: 2, skills: 1, prompts: 1, themes: 1 });
  assert.equal(entry.canCheckForUpdates, false);

  const off = await json(call("/api/plugins", { action: "disable", source: entry.source, scope: "global", cwd: project }));
  assert.equal(off.body.packages[0].status, "disabled");
  assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).packages, [{ source: entry.source, extensions: [], skills: [], prompts: [], themes: [] }]);
  const on = await json(call("/api/plugins", { action: "enable", source: entry.source, scope: "global", cwd: project }));
  assert.equal(on.body.packages[0].status, "loaded");
  assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).packages, [entry.source]);

  const check = await json(call("/api/plugins/check", { cwd: project }));
  assert.deepEqual(check.body.updates.map((u: any) => u.state), ["unsupported"]);

  const removed = await json(call("/api/plugins", { action: "remove", source: pkg, cwd: project }));
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.packages, []);
  const missing = await json(call("/api/plugins", { action: "remove", source: pkg, cwd: project }));
  assert.equal(missing.status, 500);
  assert.match(missing.body.error, /No matching package/);
  // Install, off, on and remove told the workflow plugins (T9.5/4); the failed remove did not.
  assert.equal(changes.length, 4);
});

test("real pi: a filtered entry counts what it lets through; project packages only once trusted", { skip, timeout: 120_000 }, async (t) => {
  const { agentDir, pkg, project, call, json } = await setup(t);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [{ source: pkg, skills: [], prompts: ["!review.md"] }], extensions: ["-extensions/mine.ts"] }));
  const cwd = encodeURIComponent(project);
  const listed = await json(call(`/api/plugins?cwd=${cwd}`));
  const [entry] = listed.body.packages;
  assert.deepEqual([entry.filtered, entry.status, entry.counts], [true, "loaded", { extensions: 1, skills: 0, prompts: 0, themes: 1 }]);
  assert.deepEqual(listed.body.standaloneExtensions.map((e: any) => e.enabled), [false]);

  // "Disable all" leaves the filtered entry as it is and says why.
  const bulk = await json(call("/api/plugins", { action: "disable", packages: [{ source: pkg, scope: "global" }, { source: "npm:gone", scope: "global" }], cwd: project }));
  assert.match(bulk.body.results[0].error, /resource filters/);
  assert.equal(bulk.body.results[1].error, "Package is not configured");

  const refused = await json(call("/api/plugins", { action: "install", source: pkg, scope: "project", cwd: project }));
  assert.equal(refused.status, 403);
  writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ [project]: true }));
  const local = await json(call("/api/plugins", { action: "install", source: pkg, scope: "project", cwd: project }));
  assert.equal(local.status, 200, JSON.stringify(local.body));
  assert.equal(local.body.projectResourcesLoaded, true);
  const projectEntry = local.body.packages.find((p: any) => p.scope === "project");
  const globalEntry = local.body.packages.find((p: any) => p.scope === "global");
  // The project entry replaces the global one of the same package, as in pi.
  assert.deepEqual(projectEntry.counts, { extensions: 1, skills: 1, prompts: 1, themes: 1 });
  assert.equal(globalEntry.status, "installed");
  assert.equal(JSON.parse(readFileSync(join(project, ".pi", "settings.json"), "utf8")).packages.length, 1);
});

test("real pi: refusals name no internals", { skip, timeout: 60_000 }, async (t) => {
  const { home, project, call, json } = await setup(t);
  assert.equal((await call("/api/plugins", { action: "install", source: "--help", cwd: project })).status, 400);
  assert.equal((await call("/api/plugins", { action: "install", source: "a\nb", cwd: project })).status, 400);
  assert.equal((await call("/api/plugins", { action: "update", packages: [{ source: "x" }], cwd: project })).status, 400);
  assert.equal((await call(`/api/plugins?cwd=${encodeURIComponent(join(home, "elsewhere"))}`)).status, 403);
  const gone = await json(call("/api/plugins", { action: "install", source: join(home, "nope"), cwd: project }));
  assert.equal(gone.status, 500);
  assert.ok(gone.body.error.length <= 300);
});
