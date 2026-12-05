// Settings › Agents' profiles (Pi Web's app/api/subagents/profiles route
// tests and the profile parts of lib/subagents.test.mjs, taken over): what is
// listed, what a save writes and keeps, the built-ins' switch by name, the
// project folder's limits, and which profiles a run may use.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { fakePiTestApp } from "@pi2web/server/testing";
import { createSubagentsModule } from "./index.ts";
import { listProfiles, listProfilesSync, parseProfile } from "./services/profiles.ts";

async function setup(t: { after(fn: () => unknown): void }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-agents-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, "project");
  mkdirSync(project);
  const agentDir = join(base, "agent");
  mkdirSync(agentDir);
  await ChosenFolders.at(join(base, "state")).add(project);
  const { call, processes } = fakePiTestApp([createSubagentsModule()], { P2W_STATE_DIR: join(base, "state"), PI_CODING_AGENT_DIR: agentDir, HOME: base });
  t.after(() => processes.closeAll());
  const json = async (res: Response | Promise<Response>) => {
    const r = await res;
    return { status: r.status, body: (await r.json()) as any };
  };
  return { base, project, agentDir, call, json };
}

const profile = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  displayName: name,
  description: `${name} agent`,
  systemPrompt: "Be brief.",
  tools: ["read", "grep"],
  loadSkills: false,
  loadExtensions: false,
  promptMode: "append",
  inheritContext: false,
  runInBackground: false,
  enabled: true,
  ...extra,
});

test("the list holds the built-ins, global and project profiles; a save writes 0600 and reads back", async (t) => {
  const { project, agentDir, call, json } = await setup(t);
  const listed = await json(call(`/api/subagents/profiles?cwd=${encodeURIComponent(project)}`));
  assert.deepEqual(listed.body.profiles.map((p: any) => `${p.scope}:${p.name}`), ["builtin:explore", "builtin:general-purpose", "builtin:plan"]);
  assert.deepEqual(listed.body.profiles.find((p: any) => p.name === "explore").tools, ["read", "grep", "find", "ls"]);

  const saved = await json(call("/api/subagents/profiles", { cwd: project, scope: "global", profile: profile("reviewer", { tools: ["read", "teleport"], thinking: "high", model: "mock/mock-1" }) }, "PUT"));
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.profile.tools, ["read"], "only pi's built-in tools");
  const file = join(agentDir, "agents", "reviewer.md");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(readFileSync(file, "utf8"), /^---\ndescription: reviewer agent\n[\s\S]*thinking: high\n[\s\S]*---\n\nBe brief\.\n$/);
  await json(call("/api/subagents/profiles", { cwd: project, scope: "project", profile: profile("local") }, "PUT"));
  const after = await json(call(`/api/subagents/profiles?cwd=${encodeURIComponent(project)}`));
  assert.deepEqual(after.body.profiles.filter((p: any) => p.scope !== "builtin").map((p: any) => `${p.scope}:${p.name}`), ["project:local", "global:reviewer"]);

  assert.equal((await call("/api/subagents/profiles", { cwd: project, scope: "global", name: "reviewer" }, "DELETE")).status, 200);
  assert.equal((await json(call(`/api/subagents/profiles?cwd=${encodeURIComponent(project)}`))).body.profiles.some((p: any) => p.name === "reviewer"), false);
});

test("a save keeps the keys another runtime owns, and never overwrites a broken file", async (t) => {
  const { project, agentDir, call } = await setup(t);
  mkdirSync(join(agentDir, "agents"));
  const file = join(agentDir, "agents", "orchestrator.md");
  writeFileSync(file, "---\ndescription: old\nallowed_subagents: [explore]\ntools: read, ext:codegraph\nextensions: pi-advisor-flow\n---\n\nOld prompt\n");
  assert.equal((await call("/api/subagents/profiles", { cwd: project, scope: "global", profile: profile("orchestrator", { loadExtensions: true }) }, "PUT")).status, 200);
  const text = readFileSync(file, "utf8");
  assert.match(text, /allowed_subagents:\n {2}- explore/);
  assert.match(text, /tools: read, grep, ext:codegraph/);
  assert.match(text, /extensions: pi-advisor-flow/, "a whitelist stays as written");

  writeFileSync(file, "---\ndescription: [unclosed\n---\n\nbody\n");
  const refused = await call("/api/subagents/profiles", { cwd: project, scope: "global", profile: profile("orchestrator") }, "PUT");
  assert.equal(refused.status, 400);
  assert.match(((await refused.json()) as any).error, /frontmatter is invalid/);
  assert.match(readFileSync(file, "utf8"), /\[unclosed/);
});

test("a built-in is switched off by name in agents/settings.json, other keys and names kept", async (t) => {
  const { project, agentDir, call, json } = await setup(t);
  mkdirSync(join(agentDir, "agents"));
  const settings = join(agentDir, "agents", "settings.json");
  writeFileSync(settings, JSON.stringify({ version: 1, builtInEnabled: true, disabledBuiltIns: ["future-agent"] }));
  const off = await json(call("/api/subagents/profiles", { cwd: project, scope: "builtin", name: "Plan", enabled: false }, "PATCH"));
  assert.equal(off.body.profile.enabled, false);
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), { version: 1, builtInEnabled: true, disabledBuiltIns: ["future-agent", "plan"] });
  const listed = await json(call(`/api/subagents/profiles?cwd=${encodeURIComponent(project)}`));
  assert.equal(listed.body.profiles.find((p: any) => p.name === "plan").enabled, false);
  await call("/api/subagents/profiles", { cwd: project, scope: "builtin", name: "plan", enabled: true }, "PATCH");
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")).disabledBuiltIns, ["future-agent"]);

  // A file's switch is its own `enabled:`.
  await call("/api/subagents/profiles", { cwd: project, scope: "global", profile: profile("helper") }, "PUT");
  await call("/api/subagents/profiles", { cwd: project, scope: "global", name: "helper", enabled: false }, "PATCH");
  assert.match(readFileSync(join(agentDir, "agents", "helper.md"), "utf8"), /enabled: false/);
  assert.equal((await call("/api/subagents/profiles", { cwd: project, scope: "global", name: "nobody", enabled: false }, "PATCH")).status, 404);
});

test("refusals: bad names, folders outside the allowed ones, a project folder that leads outside", async (t) => {
  const { base, project, call } = await setup(t);
  assert.equal((await call("/api/subagents/profiles", { cwd: project, scope: "global", profile: profile("../evil") }, "PUT")).status, 400);
  assert.equal((await call("/api/subagents/profiles", { cwd: project, scope: "builtin", name: "x" }, "DELETE")).status, 400);
  const outside = join(base, "elsewhere");
  mkdirSync(outside);
  assert.equal((await call(`/api/subagents/profiles?cwd=${encodeURIComponent(outside)}`)).status, 403);
  // `.pi` pointing out of the project: nothing is written through it.
  symlinkSync(outside, join(project, ".pi"));
  const refused = await call("/api/subagents/profiles", { cwd: project, scope: "project", profile: profile("sneaky") }, "PUT");
  assert.equal(refused.status, 400);
  assert.match(((await refused.json()) as any).error, /outside the project root/);
});

test("a run uses a project profile only in a trusted folder; a same-name file replaces the built-in", async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-agents-list-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, "agent", "agents"), { recursive: true });
  mkdirSync(join(base, "project", ".pi", "agents"), { recursive: true });
  writeFileSync(join(base, "agent", "agents", "explore.md"), "---\ndescription: my explore\ntools: read\n---\n\nMine\n");
  writeFileSync(join(base, "project", ".pi", "agents", "explore.md"), "---\ndescription: project explore\ntools: bash\n---\n\nProject's\n");
  const source = { agentDir: join(base, "agent"), disabledBuiltIns: ["plan"] };
  const untrusted = await listProfiles(source, join(base, "project"), false);
  assert.equal(untrusted.find((p) => p.name === "explore")?.description, "my explore");
  assert.equal(untrusted.find((p) => p.name === "plan")?.enabled, false);
  const trusted = await listProfiles(source, join(base, "project"), true);
  assert.deepEqual(trusted.find((p) => p.name === "explore")?.tools, ["bash"]);
  // The workflow engine's synchronous read gives the same list.
  assert.deepEqual(listProfilesSync(source, join(base, "project"), false), untrusted);
  assert.deepEqual(listProfilesSync(source, join(base, "project"), true), trusted);
});

test("profile files read leniently: tool spellings, lists, switches, a bad name", () => {
  const read = (text: string) => parseProfile(text, "/x/agent.md", "global");
  assert.deepEqual(read("---\ntools: all\n---\n")?.tools, ["read", "bash", "edit", "write", "grep", "find", "ls"]);
  assert.deepEqual(read("---\ntools: none\n---\n")?.tools, []);
  assert.deepEqual(read("---\ntools: read, bash\ndisallowed_tools: bash\n---\n")?.tools, ["read"]);
  const listed = read("---\nskills: [review, '', 3, review]\nextensions: none\n---\n");
  assert.deepEqual([listed?.skills, listed?.loadSkills, listed?.loadExtensions], [["review"], true, false]);
  assert.deepEqual(read("---\nthinking: loud\nmax_turns: 2.7\nprompt_mode: replace\n---\nP")?.thinking, undefined);
  assert.equal(read("---\nmax_turns: 2.7\n---\n")?.maxTurns, 2);
  assert.equal(read("---\nname: '../x'\n---\n"), undefined);
  assert.equal(read("no frontmatter")?.systemPrompt, "no frontmatter");
});
