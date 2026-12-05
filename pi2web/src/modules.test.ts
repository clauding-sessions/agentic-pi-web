import assert from "node:assert/strict";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

test("overlapping paths reach their module: /api/agent/running is the list's, not a session named running", async (t) => {
  const { call, processes } = fakePiTestApp([...MODULES]);
  t.after(() => processes.closeAll());
  const running = (await (await call("/api/agent/running")).json()) as Record<string, unknown>;
  assert.equal(typeof running.sessionListVersion, "number");
  assert.deepEqual(running.runningSessionIds, []);
});
