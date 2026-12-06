// Settings › Skills on the fake pi: install and update run the pinned skills
// CLI with the source after `--`, project installs need pi's trust, search and
// checks go to skills.sh and GitHub. Listing, switch and documents against the
// real pi: skills.integration.test.ts.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { fakePiTestApp } from "@pi2web/server/testing";
import { createSettingsModule } from "./index.ts";
import { SKILLS_CLI, cliEnvironment, type RunSkillsCli } from "./services/skills-cli.ts";

async function setup(t: { after(fn: () => unknown): void }, runSkillsCli: RunSkillsCli, fetchImpl?: typeof fetch) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-skills-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, "project");
  mkdirSync(project);
  const agentDir = join(base, "agent");
  mkdirSync(agentDir);
  await ChosenFolders.at(join(base, "state")).add(project);
  const module = createSettingsModule({ runSkillsCli, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  const { call, processes } = fakePiTestApp([module], { P2W_STATE_DIR: join(base, "state"), PI_CODING_AGENT_DIR: agentDir, HOME: base });
  t.after(() => processes.closeAll());
  const json = async (res: Response | Promise<Response>) => {
    const r = await res;
    return { status: r.status, body: (await r.json()) as any };
  };
  return { base, project, agentDir, call, json };
}

test("install: the pinned CLI, the source after --, project installs only in a trusted folder", async (t) => {
  const runs: { args: readonly string[]; cwd: string }[] = [];
  let output = "Installed 1 skill";
  const { base, project, agentDir, call, json } = await setup(t, async (args, options) => {
    runs.push({ args, cwd: options.cwd });
    return { code: 0, output };
  });
  assert.deepEqual(await json(call("/api/skills/install", { package: "--evil", scope: "global" })), { status: 200, body: { success: true, output } });
  assert.deepEqual(runs[0], { args: ["add", "-y", "--agent", "pi", "-g", "--", "--evil"], cwd: base });
  // A folder with project resources pi has not trusted.
  mkdirSync(join(project, ".pi"));
  writeFileSync(join(project, ".pi", "settings.json"), "{}");
  const denied = await json(call("/api/skills/install", { package: "o/r@s", scope: "project", cwd: project }));
  assert.equal(denied.status, 403);
  writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ [project]: true }));
  assert.equal((await call("/api/skills/install", { package: "o/r@s", scope: "project", cwd: project })).status, 200);
  assert.deepEqual(runs[1], { args: ["add", "-y", "--agent", "pi", "--", "o/r@s"], cwd: project });
  output = "x  Installation failed";
  assert.deepEqual(await json(call("/api/skills/install", { package: "o/r@s" })), { status: 500, body: { error: "x  Installation failed" } });
  assert.equal((await call("/api/skills/install", { package: "a\nb" })).status, 400);
  assert.equal((await call("/api/skills/install", { package: "o/r@s", scope: "project", cwd: join(base, "agent") })).status, 403);
});

test("the CLI is pinned to one version and gets none of Pi2Web's settings", () => {
  assert.match(SKILLS_CLI, /^skills@\d+\.\d+\.\d+$/);
  const env = cliEnvironment({ PATH: "/bin", P2W_PASSWORD: "x", PI_WEB_PASSWORD: "y", OPENAI_API_KEY: "k" });
  assert.deepEqual(Object.keys(env).sort(), ["FORCE_COLOR", "NO_COLOR", "OPENAI_API_KEY", "PATH", "npm_config_yes"]);
});

test("search asks skills.sh and sorts by installs; then the skills CLI's find; with neither a short 502", async (t) => {
  let asked = "";
  const ok = await setup(t, async () => ({ code: 0, output: "" }), (async (url: string | URL) => {
    asked = String(url);
    return new Response(JSON.stringify({ skills: [{ id: "o/r/a", name: "a", source: "o/r", installs: 5 }, { id: "o/r/b", name: "b", source: "o/r", installs: 1500 }, { name: "" }] }));
  }) as typeof fetch);
  const found = await ok.json(ok.call("/api/skills/search", { query: "pdf tools", limit: 10 }));
  assert.equal(asked, "https://skills.sh/api/search?q=pdf%20tools&limit=10");
  assert.deepEqual(found.body.results, [
    { package: "o/r@b", installs: "1.5K installs", url: "https://skills.sh/o/r/b" },
    { package: "o/r@a", installs: "5 installs", url: "https://skills.sh/o/r/a" },
  ]);
  const offline = (async () => { throw new Error("offline"); }) as typeof fetch;
  let findArgs: readonly string[] = [];
  const cli = await setup(t, async (args) => {
    findArgs = args;
    return { code: 0, output: "\nowner/repo@pdf-tools 12.5K installs\n└ https://skills.sh/owner/repo/pdf-tools\n\nother/x@y 3 installs\n" };
  }, offline);
  assert.deepEqual((await cli.json(cli.call("/api/skills/search", { query: "-pdf", limit: 1 }))).body.results, [{ package: "owner/repo@pdf-tools", installs: "12.5K installs", url: "https://skills.sh/owner/repo/pdf-tools" }]);
  assert.deepEqual(findArgs, ["find", "--", "-pdf"], "the query after --");
  const down = await setup(t, async () => ({ code: 0, output: "No skills found for \"x\"" }), offline);
  assert.deepEqual(await down.json(down.call("/api/skills/search", { query: "x" })), { status: 502, body: { error: "skills.sh could not be reached" } });
  assert.equal((await down.call("/api/skills/search", { query: " " })).status, 400);
});

