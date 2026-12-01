/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Project trust on the fake pi (from Pi Web's project-trust route and lib
// tests): the status as pi resolves it from its files, the dialog's listing,
// and trusting through pi (here a stand-in that writes trust.json as pi does;
// src/trust.integration.test.ts runs the real pi).
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { settingsModule } from "./index.ts";
import { projectTrustStatus } from "./trust-status.ts";

type T = { after(fn: () => unknown): void };

function setup(t: T, trustProject?: (cwd: string) => Promise<void>) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "p2w-trust-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const agentDir = path.join(home, ".pi", "agent");
  const project = path.join(home, "work", "project");
  fs.mkdirSync(project, { recursive: true });
  // The project is a session's folder, so the allow-list holds it.
  const sessions = path.join(agentDir, "sessions", "--p--");
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, "s.jsonl"), JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: "2026-01-01T00:00:00.000Z", cwd: project }) + "\n");
  const trustFile = path.join(agentDir, "trust.json");
  const { call, processes } = fakePiTestApp([settingsModule], { HOME: home, PI_CODING_AGENT_DIR: agentDir, P2W_STATE_DIR: path.join(home, "state") }, "/usr/bin/pi", trustProject ? { trustProject } : {});
  t.after(() => processes.closeAll());
  const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;
  return { home, agentDir, project, trustFile, call, json };
}

test("status as pi resolves it: resources that need trust, the nearest decision, inherited or exact", async (t) => {
  const { home, agentDir, project, trustFile } = setup(t);
  assert.deepEqual(await projectTrustStatus(project, agentDir, home), { requiresTrust: false, trusted: true, decision: null, inherited: false });
  // A bare `.pi` needs no trust; the user's own ~/.agents/skills does not count either.
  fs.mkdirSync(path.join(project, ".pi"));
  fs.mkdirSync(path.join(home, ".agents", "skills"), { recursive: true });
  assert.equal((await projectTrustStatus(project, agentDir, home)).requiresTrust, false);
  fs.writeFileSync(trustFile, JSON.stringify({ [path.dirname(project)]: false }));
  assert.deepEqual(await projectTrustStatus(project, agentDir, home), { requiresTrust: false, trusted: false, decision: false, decisionPath: path.dirname(project), inherited: true });

  fs.writeFileSync(path.join(project, ".pi", "settings.json"), "{}");
  assert.deepEqual(await projectTrustStatus(project, agentDir, home), { requiresTrust: true, trusted: false, decision: false, decisionPath: path.dirname(project), inherited: true });
  fs.writeFileSync(trustFile, JSON.stringify({ [path.dirname(project)]: false, [project]: true }));
  assert.deepEqual(await projectTrustStatus(project, agentDir, home), { requiresTrust: true, trusted: true, decision: true, decisionPath: project, inherited: false });

  // `.agents/skills` in a folder above makes the project need trust too.
  fs.rmSync(path.join(project, ".pi"), { recursive: true });
  fs.mkdirSync(path.join(home, "work", ".agents", "skills"), { recursive: true });
  assert.equal((await projectTrustStatus(project, agentDir, home)).requiresTrust, true);
});

test("GET: the status with the project's MCP file; an unreadable trust.json is said, not thrown", async (t) => {
  const { project, trustFile, call, json } = setup(t);
  fs.mkdirSync(path.join(project, ".pi"));
  fs.writeFileSync(path.join(project, ".pi", "settings.json"), "{}");
  const status = await json(call(`/api/project-trust?cwd=${encodeURIComponent(project)}`));
  assert.deepEqual(status, {
    requiresTrust: true, trusted: false, decision: null, inherited: false,
    mcpFile: { scope: "project", path: path.join(project, ".pi", "mcp.json"), exists: false, problems: [] }, mcpServers: [],
  });
  fs.writeFileSync(path.join(project, ".pi", "mcp.json"), "{}");
  assert.equal(typeof (await json(call(`/api/project-trust?cwd=${encodeURIComponent(project)}`))).mcpError, "string");

  fs.mkdirSync(path.dirname(trustFile), { recursive: true });
  fs.writeFileSync(trustFile, "{ half");
  const broken = await call(`/api/project-trust?cwd=${encodeURIComponent(project)}`);
  assert.equal(broken.status, 500);
  const body = await broken.json() as any;
  assert.equal(body.reason, "trust-unreadable");
  assert.ok(Array.isArray(body.mcpServers));
  assert.doesNotMatch(body.error, /\//, "no server path in the error");
});

test("POST: pi saves the decision, the answer reads it back; refusals carry reasons", async (t) => {
  let asked: string | undefined;
  const { home, project, trustFile, call, json } = setup(t, async (cwd) => {
    asked = cwd;
    fs.mkdirSync(path.dirname(trustFile), { recursive: true });
    fs.writeFileSync(trustFile, JSON.stringify({ [cwd]: true }));
  });
  const notRequired = await json(call("/api/project-trust", { cwd: project }));
  assert.equal(notRequired.reason, "trust-not-required");
  assert.equal(asked, undefined);

  fs.mkdirSync(path.join(project, ".pi", "extensions"), { recursive: true });
  const trusted = await call("/api/project-trust", { cwd: project });
  assert.equal(trusted.status, 200);
  assert.deepEqual(await trusted.json(), { requiresTrust: true, trusted: true, decision: true, decisionPath: project, inherited: false });
  assert.equal(asked, project);

  assert.equal((await json(call("/api/project-trust", { cwd: home }))).reason, "cwd-denied");
  assert.equal((await call("/api/project-trust", { cwd: "relative" })).status, 400);
  assert.equal((await call(`/api/project-trust?cwd=${encodeURIComponent(path.join(home, "nope"))}`)).status, 403);
});

test("POST: when pi saved nothing, the answer says so", async (t) => {
  const { project, call, json } = setup(t, async () => {});
  fs.mkdirSync(path.join(project, ".pi"));
  fs.writeFileSync(path.join(project, ".pi", "mcp.json"), "{}");
  const res = await call("/api/project-trust", { cwd: project });
  assert.equal(res.status, 500);
  assert.deepEqual(await json(res), { error: "pi did not save the trust decision", reason: "internal" });
});
