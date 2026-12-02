/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { fakePiTestApp } from "@pi2web/server/testing";
import { importSystemPi, skipWithoutPi } from "../../../packages/web/test-support/system-pi.mjs";
import { settingsModule } from "./index.ts";
import { TrustStore } from "@pi2web/pi-config";

type T = { after(fn: () => unknown): void };

async function trustApp(t: T) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-trust-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, "project");
  mkdirSync(project);
  const agentDir = join(base, "agent");
  const stateDir = join(base, "state");
  await ChosenFolders.at(stateDir).add(project);
  const { call, processes } = fakePiTestApp([settingsModule], { P2W_STATE_DIR: stateDir, PI_CODING_AGENT_DIR: agentDir, HOME: base });
  t.after(() => processes.closeAll());
  const json = async (res: Response | Promise<Response>) => {
    const r = await res;
    return { status: r.status, body: (await r.json()) as any };
  };
  const status = (cwd = project) => json(call(`/api/project-trust?cwd=${encodeURIComponent(cwd)}`));
  const trust = (cwd = project) => json(call("/api/project-trust", { cwd }));
  return { base, project, agentDir, stateDir, call, processes, json, status, trust };
}

test("a fresh folder needs no trust; one with project resources is untrusted until trusted, in pi's trust.json", async (t) => {
  const { project, agentDir, status, trust } = await trustApp(t);
  const fresh = await status();
  assert.equal(fresh.status, 200);
  assert.deepEqual([fresh.body.requiresTrust, fresh.body.trusted, fresh.body.decision], [false, true, null]);
  assert.deepEqual(await trust(), { status: 409, body: { error: "This project has no resources that require trust", reason: "trust-not-required" } });

  mkdirSync(join(project, ".pi", "extensions"), { recursive: true });
  const untrusted = await status();
  assert.deepEqual([untrusted.body.requiresTrust, untrusted.body.trusted, untrusted.body.decision], [true, false, null]);
  const trusted = await trust();
  assert.deepEqual(trusted, { status: 200, body: { requiresTrust: true, trusted: true, decision: true, decisionPath: project, inherited: false } });
  assert.equal(readFileSync(join(agentDir, "trust.json"), "utf8"), `${JSON.stringify({ [project]: true }, null, 2)}\n`);
  const after = await status();
  assert.deepEqual([after.body.trusted, after.body.decisionPath, after.body.inherited], [true, project, false]);
});

test("a decision for an ancestor is inherited; a false one keeps the folder untrusted", async (t) => {
  const { base, project, agentDir, status } = await trustApp(t);
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(project, ".pi", "settings.json"), "{}");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ [base]: true }));
  const inherited = await status();
  assert.deepEqual([inherited.body.trusted, inherited.body.decisionPath, inherited.body.inherited], [true, base, true]);
  writeFileSync(join(agentDir, "trust.json"), JSON.stringify({ [base]: true, [project]: false }));
  assert.equal((await status()).body.trusted, false);
});

test(".agents/skills in an ancestor needs trust, the user's own ~/.agents/skills does not", async (t) => {
  const { base, project, status } = await trustApp(t);
  mkdirSync(join(base, ".agents", "skills"), { recursive: true });
  assert.equal((await status()).body.requiresTrust, false, "the home folder's skills are the user's");
  mkdirSync(join(project, ".agents", "skills"), { recursive: true });
  assert.equal((await status()).body.requiresTrust, true);
});

test("an unreadable trust.json is said, not guessed; its lock is respected, a stale one taken over", async (t) => {
  const { project, agentDir, status, trust } = await trustApp(t);
  mkdirSync(join(project, ".pi", "skills"), { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "trust.json"), "{ broken");
  const broken = await status();
  assert.equal(broken.status, 500);
  assert.equal(broken.body.reason, "trust-unreadable");
  assert.deepEqual(broken.body.mcpServers, [], "the listing still comes along");
  assert.equal((await trust()).body.reason, "trust-unreadable");
  assert.equal(readFileSync(join(agentDir, "trust.json"), "utf8"), "{ broken", "never overwritten");

  writeFileSync(join(agentDir, "trust.json"), "{}");
  mkdirSync(join(agentDir, "trust.json.lock"));
  assert.deepEqual([(await trust()).status, (await trust()).body.reason], [409, "trust-unreadable"], "another process holds the lock");
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(agentDir, "trust.json.lock"), old, old);
  assert.equal((await trust()).status, 200, "a lock left by a dead process is taken over");
});

test("trusting stops the folder's idle pi processes and refuses while one works", async (t) => {
  const { project, processes, trust } = await trustApp(t);
  mkdirSync(join(project, ".pi", "prompts"), { recursive: true });
  const proc = await processes.open({ cwd: project });
  proc.running = true;
  assert.deepEqual(await trust(), { status: 409, body: { error: "Wait for the active session to finish before trusting this project", reason: "session-busy" } });
  proc.running = false;
  assert.equal((await trust()).status, 200);
  assert.equal(processes.get(proc.sessionId), undefined, "it starts again with the project's resources");
});

test("the folder must be absolute, in the file scope and a folder", async (t) => {
  const { base, status, trust } = await trustApp(t);
  assert.deepEqual(await status("relative"), { status: 400, body: { error: "cwd must be an absolute path", reason: "cwd-invalid" } });
  mkdirSync(join(base, "elsewhere"));
  assert.equal((await status(join(base, "elsewhere"))).body.reason, "cwd-denied");
  assert.equal((await trust(join(base, "elsewhere"))).body.reason, "cwd-denied");
});

test("the dialog's MCP listing names what trusting connects, never a literal value", async (t) => {
  const { project, status } = await trustApp(t);
  mkdirSync(join(project, ".pi"));
  writeFileSync(join(project, ".pi", "mcp.json"), JSON.stringify({
    mcpServers: {
      tools: { command: "uvx", args: ["tools-mcp", "--token", "sk-literal"], env: { API_KEY: "${TOOLS_KEY}", RAW: "literal-secret" } },
      docs: { url: "https://docs.example/mcp?key=literal-url-secret", headers: { Authorization: "!echo Bearer $(gh auth token)" } },
      quiet: { enabled: false, exposure: "codemode" },
      odd: "text",
    },
  }));
  const { body } = await status();
  assert.equal(body.requiresTrust, true);
  assert.equal(body.mcpFile.path, join(project, ".pi", "mcp.json"));
  assert.deepEqual(body.mcpFile.problems, []);
  const [tools, docs, quiet, odd] = body.mcpServers;
  // Nobody trusts the folder yet: its command and arguments are shown as written, since trusting runs them.
  assert.deepEqual([tools.name, tools.transport, tools.envNames, tools.command, tools.args, tools.masked, tools.validated], ["tools", "stdio", ["API_KEY", "RAW"], "uvx", ["tools-mcp", "--token", "sk-literal"], false, true]);
  assert.deepEqual(tools.variableReferences, [{ kind: "env", name: "API_KEY", variables: ["TOOLS_KEY"] }]);
  assert.deepEqual([docs.transport, docs.usesOAuth, docs.commandFields], ["http", false, [{ kind: "header", name: "Authorization" }]]);
  // An override of a global server that does not exist: listed, refused as pi refuses it.
  assert.deepEqual([quiet.enabled, quiet.override, quiet.invalidError], [false, { keys: ["enabled", "exposure"] }, 'server "quiet" needs "command" or "url", or a global server to override']);
  assert.equal(odd.notAnObject, true);
  // Env and header values are never sent, and a secret in the URL is masked.
  assert.equal(docs.url, "https://docs.example/mcp?key=•••");
  assert.doesNotMatch(JSON.stringify(body), /literal-secret|literal-url-secret|gh auth/);
});

test("the listing reports a broken or outside file instead of reading it", async (t) => {
  const { base, project, status } = await trustApp(t);
  mkdirSync(join(project, ".pi"));
  writeFileSync(join(project, ".pi", "mcp.json"), "{ not json");
  assert.equal((await status()).body.mcpFile.problems[0].reason, "unparsable");
  rmSync(join(project, ".pi", "mcp.json"));
  writeFileSync(join(base, "elsewhere.json"), JSON.stringify({ mcpServers: { x: { command: "x" } } }));
  symlinkSync(join(base, "elsewhere.json"), join(project, ".pi", "mcp.json"));
  const outside = (await status()).body;
  assert.equal(outside.mcpFile.problems[0].reason, "link-outside");
  assert.deepEqual(outside.mcpServers, []);
});

test("pi's own trust store reads what Pi2Web writes, and Pi2Web what pi writes", { skip: skipWithoutPi }, async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-trust-pi-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const { ProjectTrustStore } = (await importSystemPi("@earendil-works/pi-coding-agent", "dist/core/trust-manager.js")) as {
    ProjectTrustStore: new (agentDir: string) => { get(cwd: string): boolean | null; set(cwd: string, decision: boolean): void };
  };
  const agentDir = join(base, "agent");
  const ours = new TrustStore(agentDir);
  const theirs = new ProjectTrustStore(agentDir);
  for (const name of ["a", "b"]) mkdirSync(join(base, name));
  await ours.trust(join(base, "a"));
  assert.equal(theirs.get(join(base, "a")), true);
  assert.equal(theirs.get(join(base, "a", "deeper")), true);
  theirs.set(join(base, "b"), false);
  assert.deepEqual(await ours.entry(join(base, "b")), { path: join(base, "b"), decision: false });
  assert.deepEqual(await ours.entry(join(base, "a")), { path: join(base, "a"), decision: true }, "pi's write kept ours");
});

test("a folder reached through a link is trusted by its real path, as pi keys trust.json", async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-trust-link-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, "real", ".pi", "skills"), { recursive: true });
  symlinkSync(join(base, "real"), join(base, "via"));
  const store = new TrustStore(join(base, "agent"));
  assert.equal(await store.trust(join(base, "via")), join(base, "real"));
  const status = await store.status(join(base, "via"), base);
  assert.deepEqual([status.trusted, status.decisionPath, status.inherited], [true, join(base, "real"), false]);
});
