// fork and clone through the chat route, on the fake pi: the process follows
// pi to the copy, the source's pages leave, refusals keep the source as it was.
// The copies themselves are pi's: fork.integration.test.ts runs the real pi.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiApp, has, stream } from "../test-support.ts";

async function newSession(call: ReturnType<typeof fakePiApp>["call"]): Promise<string> {
  return ((await (await call("/api/agent/new", { cwd: tmpdir(), type: "ensure_session" })).json()) as { sessionId: string }).sessionId;
}

test("a fork moves the process to the copy and the source's pages reconnect", async (t) => {
  const { call, processes } = fakePiApp();
  t.after(() => processes.closeAll());
  const source = await newSession(call);
  const proc = processes.get(source)!;
  const page = await stream(call, source);
  await page.until(has("connected"));
  const res = await call(`/api/agent/${source}`, { type: "fork", entryId: "e2" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { success: true, data: { cancelled: false, newSessionId: "fake-fork-1", text: "forked text" } });
  assert.equal(processes.get("fake-fork-1"), proc, "the same pi serves the copy");
  assert.equal(processes.get(source), undefined);
  // The source's stream closed; the copy's opens on the moved process.
  const copy = await stream(call, "fake-fork-1");
  await copy.until((events) => events.some((e) => e.type === "connected" && e.sessionId === "fake-fork-1"));
  await copy.close();
});

test("a fork a handler cancels, or one asked while the session works, leaves it where it was", async (t) => {
  const { call, processes } = fakePiApp();
  t.after(() => processes.closeAll());
  const source = await newSession(call);
  const cancelled = await call(`/api/agent/${source}`, { type: "fork", entryId: "cancel" });
  assert.deepEqual(await cancelled.json(), { success: true, data: { cancelled: true } });
  assert.ok(processes.get(source));
  await processes.get(source)!.client.request({ type: "hold" });
  const busy = await call(`/api/agent/${source}`, { type: "fork", entryId: "e2" });
  assert.equal(busy.status, 409);
  assert.match(((await busy.json()) as { error: string }).error, /Wait for the current response/);
  assert.equal((await call(`/api/agent/${source}`, { type: "fork", entryId: "../x" })).status, 400, "entry ids are checked");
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
