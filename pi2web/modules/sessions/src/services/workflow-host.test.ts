import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig, type ServerContext } from "@pi2web/server";
import { fakePiTestApp } from "@pi2web/server/testing";
import { sessionOperations } from "./workflow-host.ts";

const SESSION = "11111111-2222-4333-8444-555555555555";

test("the workflow engine's session operations read, rename, pin and delete Pi's session files", async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-sessions-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const agent = join(base, "agent");
  const stateDir = join(base, "state");
  const folder = join(agent, "sessions", "--project--");
  mkdirSync(folder, { recursive: true });
  mkdirSync(join(base, "project"));
  const lines = [
    { type: "session", version: 3, id: SESSION, timestamp: "2026-12-01T10:00:00.000Z", cwd: join(base, "project") },
    { type: "message", id: "u1", parentId: null, timestamp: "2026-12-01T10:00:01.000Z", message: { role: "user", content: "Hello there" } },
    { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-01T10:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "General Kenobi" }] } },
  ];
  writeFileSync(join(folder, `2026-12-01T10-00-00-000Z_${SESSION}.jsonl`), lines.map((line) => JSON.stringify(line)).join("\n") + "\n");

  const app = fakePiTestApp([], { PI_CODING_AGENT_DIR: agent, HOME: base, P2W_STATE_DIR: stateDir });
  const silent = { info() {}, warn() {}, error() {}, debug() {} };
  const ctx = { config: loadConfig({ PI_CODING_AGENT_DIR: agent, HOME: base, P2W_STATE_DIR: stateDir }), processes: app.processes, log: silent } as unknown as ServerContext;
  const ops = sessionOperations(ctx);

  assert.equal(ops.sessionsDir, join(agent, "sessions"));
  assert.equal(ops.isServerSession(SESSION), false);
  assert.equal((await ops.stats(SESSION))?.totalMessages, 2);
  assert.equal(await ops.stats("missing"), undefined);

  const transcript = await ops.markdown(SESSION, { full: false });
  assert.equal(transcript?.markdown, "User: Hello there\n\nAssistant: General Kenobi", "the reference quote's converter (T9.5/5)");
  assert.equal(transcript?.messageCount, 2);

  assert.equal(await ops.rename("missing", "x"), false);
  assert.equal(await ops.rename(SESSION, "Renamed by a workflow"), true);
  assert.equal(await ops.setUiState(SESSION, { pinned: true }), true);
  assert.equal(await ops.setUiState("missing", { pinned: true }), false);

  assert.equal(await ops.deleteSessions(["missing"]), 0);
  assert.equal(await ops.deleteSessions([SESSION]), 1);
  assert.equal(await ops.stats(SESSION), undefined);
  await app.processes.closeAll();
});
