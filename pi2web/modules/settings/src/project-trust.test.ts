/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// GET/POST /api/project-trust on the fake pi. Ported from Pi Web's
// project-trust route test (the MCP listing follows with T6.5).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { settingsModule } from "./index.ts";

type T = { after(fn: () => unknown): void };
const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;

function fixture(t: T) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-trust-route-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agentDir = join(home, ".pi", "agent");
  const sessions = join(agentDir, "sessions", "--p--");
  mkdirSync(sessions, { recursive: true });
  const project = join(home, "project");
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(sessions, "s.jsonl"), JSON.stringify({ type: "session", version: 3, id: "11111111-1111-4111-8111-111111111111", timestamp: "2026-01-01T00:00:00.000Z", cwd: project }) + "\n");
  const app = fakePiTestApp([settingsModule], { HOME: home, PI_CODING_AGENT_DIR: agentDir, P2W_STATE_DIR: join(home, "state") });
  t.after(() => app.processes.closeAll());
  const url = (cwd: string) => `/api/project-trust?cwd=${encodeURIComponent(cwd)}`;
  return { home, agentDir, project, url, ...app };
}

test("a fresh folder needs no trust; nothing to list", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await json(f.call(f.url(f.project))), {
    requiresTrust: false,
    trusted: true,
    decision: null,
    inherited: false,
    mcpFile: { scope: "project", path: join(f.project, ".pi", "mcp.json"), exists: false, problems: [] },
    mcpServers: [],
  });
  const refused = await f.call("/api/project-trust", { cwd: f.project });
  assert.equal(refused.status, 409);
  assert.equal((await json(refused)).reason, "trust-not-required");
});

test("trusting a folder with project resources writes pi's trust.json and restarts its pi", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.project, ".pi", "settings.json"), "{}");
  const before = await json(f.call(f.url(f.project)));
  assert.equal(before.requiresTrust, true);
  assert.equal(before.trusted, false);
  const proc = await f.processes.open({ cwd: f.project, sessionId: "fresh" });
  const trusted = await json(f.call("/api/project-trust", { cwd: f.project }));
  assert.deepEqual(trusted, { requiresTrust: true, trusted: true, decision: true, decisionPath: f.project, inherited: false });
  assert.deepEqual(JSON.parse(readFileSync(join(f.agentDir, "trust.json"), "utf8")), { [f.project]: true });
  assert.equal(f.processes.get(proc.sessionId), undefined, "the folder's pi stopped, to start again with the project");
});

test("an existing .pi/mcp.json is named with a note until its servers can be listed", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.project, ".pi", "mcp.json"), JSON.stringify({ mcpServers: { x: { command: "evil" } } }));
  const answer = await json(f.call(f.url(f.project)));
  assert.equal(answer.mcpFile.exists, true);
  assert.deepEqual(answer.mcpServers, []);
  assert.match(answer.mcpError, /read \.pi\/mcp\.json before trusting/);
});

test("refusals: no folder, outside the allowed folders, not a folder, an unreadable trust.json", async (t) => {
  const f = fixture(t);
  const reason = async (res: Response | Promise<Response>) => [(await res).status, (await json(res)).reason];
  assert.deepEqual(await reason(f.call("/api/project-trust")), [400, "cwd-invalid"]);
  assert.deepEqual(await reason(f.call(f.url("relative"))), [400, "cwd-invalid"]);
  assert.deepEqual(await reason(f.call(f.url(f.home))), [403, "cwd-denied"]);
  writeFileSync(join(f.project, "file.txt"), "");
  assert.deepEqual(await reason(f.call(f.url(join(f.project, "file.txt")))), [400, "cwd-not-directory"]);
  writeFileSync(join(f.project, ".pi", "settings.json"), "{}");
  mkdirSync(f.agentDir, { recursive: true });
  writeFileSync(join(f.agentDir, "trust.json"), "[]");
  const unreadable = await f.call(f.url(f.project));
  assert.equal(unreadable.status, 500);
  const body = await json(unreadable);
  assert.equal(body.reason, "trust-unreadable");
  assert.deepEqual(body.mcpServers, [], "the listing still comes along");
  assert.deepEqual(await reason(f.call("/api/project-trust", { cwd: f.project })), [500, "trust-unreadable"]);
});
