import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// 07 §7: the Pi Session Trigger also sees sessions the pi CLI writes (no Pi Web wrapper).
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { CliSessionWatcher } = await jiti.import("./cli-sessions.ts");
const { subscribeSessionEvents, publishSessionEvent } = await jiti.import("./session-events.ts");

const line = (entry) => `${JSON.stringify(entry)}\n`;
const assistant = (text, stopReason, cost = 0.01, extra = {}) => line({ type: "message", id: Math.random().toString(16).slice(2, 10), message: { role: "assistant", content: [{ type: "text", text }], provider: "p", model: "m", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: cost } }, stopReason, ...extra } });
const user = (text) => line({ type: "message", id: Math.random().toString(16).slice(2, 10), message: { role: "user", content: text } });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a CLI session file: created, a finished run after a tool call, a failed run, Pi Web's own files skipped", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-cli-sessions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "--home-me-project--");
  mkdirSync(dir, { recursive: true });
  // An old file: its earlier cost counts, its earlier runs do not fire.
  const old = join(dir, "2026-01-01_old.jsonl");
  writeFileSync(old, line({ type: "session", version: 3, id: "old", cwd: "/home/me/project" }) + user("hi") + assistant("earlier", "stop", 0.5));

  const events = [];
  const off = subscribeSessionEvents((event) => events.push(event));
  t.after(off);
  const watcher = new CliSessionWatcher({ sessionsDir: root, settleMs: 50 });
  t.after(() => watcher.close());

  const file = join(dir, "2026-11-30_new.jsonl");
  writeFileSync(file, line({ type: "session", version: 3, id: "new", cwd: "/home/me/project" }));
  watcher.changed(file);
  assert.deepEqual(events.map((event) => [event.event, event.sessionId, event.source]), [["sessionCreated", "new", "cli"]]);

  appendFileSync(file, line({ type: "session_info", id: "i1", name: "Refactor" }) + user("do it") + assistant("", "toolUse"));
  watcher.changed(file);
  await wait(120);
  assert.equal(events.length, 1, "a tool call is no end of the run");
  // Half a line first: nothing until it is complete.
  const final = assistant("All done", "stop");
  appendFileSync(file, final.slice(0, 20));
  watcher.changed(file);
  appendFileSync(file, final.slice(20));
  watcher.changed(file);
  await wait(120);
  const finished = events[1];
  assert.equal(finished.event, "runFinished");
  assert.equal(finished.name, "Refactor");
  assert.equal(finished.model, "p/m");
  assert.equal(finished.lastAssistantText, "All done");
  assert.equal(Math.round(finished.costUsd * 100), 2);
  assert.deepEqual(finished.tokens, { input: 20, output: 10, cacheRead: 0, cacheWrite: 0 });
  assert.equal(events.length, 2, "reported once");

  appendFileSync(file, user("again") + assistant("", "error", 0, { errorMessage: "rate limited" }));
  watcher.changed(file);
  await wait(120);
  assert.equal(events[2].event, "runFailed");
  assert.equal(events[2].error, "rate limited");

  appendFileSync(old, user("more") + assistant("later", "stop", 0.25));
  watcher.changed(old);
  await wait(120);
  assert.equal(events[3].sessionId, "old");
  assert.equal(events[3].costUsd, 0.75, "the old file's earlier cost counts");

  // A file Pi Web's wrapper just reported is left to it.
  const own = join(dir, "2026-11-30_own.jsonl");
  writeFileSync(own, line({ type: "session", version: 3, id: "own", cwd: "/home/me/project" }));
  publishSessionEvent({ event: "sessionCreated", sessionId: "own", sessionPath: own, cwd: "/home/me/project", costUsd: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, at: new Date().toISOString() });
  const before = events.length;
  watcher.changed(own);
  appendFileSync(own, user("x") + assistant("y", "stop"));
  watcher.changed(own);
  await wait(120);
  assert.equal(events.length, before, "only Pi Web's own event, no CLI duplicate");
});
