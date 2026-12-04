import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { workflowHost } from "@pi2web/workflows";
import { MODULES } from "./modules.ts";

test("overlapping paths reach their module: /api/agent/running is the list's, not a session named running", async (t) => {
  const { call, processes } = fakePiTestApp([...MODULES]);
  t.after(() => processes.closeAll());
  const running = (await (await call("/api/agent/running")).json()) as Record<string, unknown>;
  assert.equal(typeof running.sessionListVersion, "number");
  assert.deepEqual(running.runningSessionIds, []);
});

test("workflow pushes reach the notify module's subscriptions, the Debug panel shows the workflow line (T10.1)", async (t) => {
  const state = mkdtempSync(join(tmpdir(), "p2w-modules-push-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const { call, processes } = fakePiTestApp([...MODULES], { HOME: state, PI_CODING_AGENT_DIR: join(state, "agent"), P2W_STATE_DIR: join(state, "p2w"), P2W_PUBLIC_PORT: "off" });
  t.after(() => processes.closeAll());
  t.after(() => Promise.all(MODULES.map((module) => module.close?.())));
  // Opens the workflow service, which registers its host (it answers 503 while it starts).
  await call("/api/workflows/health");
  const notify = workflowHost().notify;
  assert.ok(notify, "the workflow host has push");
  // No browser subscribed: nobody is reached, and the key exists now.
  assert.equal(await notify({ title: "t", body: "b", url: "/workflows", tag: "x" }), 0);
  assert.equal(JSON.parse(readFileSync(join(state, "p2w", "push.json"), "utf8")).subscriptions.length, 0);
  // The Debug panel's workflow line, once the service runs.
  const debug = (await (await call("/api/agent/debug")).json()) as { server: { workflows: { status: string; dbSizeBytes: number } | null } };
  assert.equal(typeof debug.server.workflows?.status, "string");
  assert.ok((debug.server.workflows?.dbSizeBytes ?? 0) > 0);
});
