// fork and clone through the chat route, on the fake pi: refusals keep the
// source as it was. The copies themselves are pi's, made in the control
// process's bridge, which the fake pi has not: fork.integration.test.ts runs
// the real pi.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiApp, has, stream } from "../test-support.ts";

async function newSession(call: ReturnType<typeof fakePiApp>["call"]): Promise<string> {
  return ((await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string }).sessionId;
}

test("a fork of a session pi has not written is refused, needs no pi, and leaves the session as it was", async (t) => {
  const { call, processes } = fakePiApp();
  t.after(() => processes.closeAll());
  const source = await newSession(call);
  const proc = processes.get(source);
  const unsaved = await call(`/api/agent/${source}`, { type: "fork", entryId: "e2" });
  assert.equal(unsaved.status, 409);
  assert.match(((await unsaved.json()) as { error: string }).error, /not been saved yet/);
  assert.equal(processes.get(source), proc);
  assert.equal((await call(`/api/agent/${source}`, { type: "fork", entryId: "../x" })).status, 400, "entry ids are checked");
  assert.equal((await call("/api/agent/no-such-session", { type: "fork", entryId: "e2" })).status, 404);
  assert.equal(processes.get("no-such-session"), undefined, "a copy starts no pi for its source");
});

test("a clone of an unsaved session is cancelled, as Pi Web's composer reports it", async (t) => {
  const { call, processes } = fakePiApp();
  t.after(() => processes.closeAll());
  const source = await newSession(call);
  const res = await call(`/api/agent/${source}`, { type: "clone", leafId: "a1" });
  assert.deepEqual(await res.json(), { success: true, data: { cancelled: true } });
  assert.ok(processes.get(source));
});

test("a session whose folder is gone is not started: its folder is named, as the composer offers a fork", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-sessions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const gone = join(dir, "gone-project");
  mkdirSync(join(dir, "--gone--"));
  const header = { type: "session", version: 3, id: "orphan", timestamp: "2026-01-01T00:00:00Z", cwd: gone };
  writeFileSync(join(dir, "--gone--", "2026-01-01T00-00-00-000Z_orphan.jsonl"), `${JSON.stringify(header)}\n`);
  const { call, processes } = fakePiApp({ PI_CODING_AGENT_SESSION_DIR: dir });
  t.after(() => processes.closeAll());

  const prompt = await call("/api/agent/orphan", { type: "prompt", message: "hi" });
  assert.equal(prompt.status, 400);
  assert.deepEqual(await prompt.json(), {
    error: `Directory does not exist: ${gone}`,
    reason: "cwd-missing",
    cwd: gone,
    code: "prompt_rejected",
    accepted: false,
  });
  const models = await call(`/api/models?cwd=${encodeURIComponent(gone)}`);
  assert.equal(models.status, 400);
  assert.equal(((await models.json()) as { reason: string }).reason, "cwd-missing");
  // The page's stream stays open and idle: the transcript is readable, pi never starts.
  const page = await stream(call, "orphan");
  await page.until(has("connected"));
  await page.close();
  assert.equal(processes.get("orphan"), undefined);
});
