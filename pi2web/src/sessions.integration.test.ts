/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// The session routes on files the real system pi wrote (format v3), with a
// mock model: the list, a session read while pi runs it and after, search,
// and how fast a warm list answers. The whole app (both modules).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["Hello", " world"] });
  home = mkdtempSync(join(tmpdir(), "p2w-sessions-real-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async <R = Record<string, unknown>>(res: Response | Promise<Response>) => (await res).json() as Promise<R>;

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 200 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

test("real pi: a session's file in the list, its history live and from the file, and search", { skip, timeout: 90_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const { sessionId } = await json<{ sessionId: string }>(call("/api/agent/new", { cwd: home, type: "prompt", message: "remember the turquoise kettle" }));
  await settle(processes, sessionId);
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "and the second question" });
  await settle(processes, sessionId);

  const list = await json<{ sessions: Record<string, unknown>[] }>(call("/api/sessions?force=1"));
  const row = list.sessions.find((s) => s.id === sessionId);
  assert.equal(row?.firstMessage, "remember the turquoise kettle");
  // Two prompts, two replies, and the system prompt pi writes as a message (pi counts it too).
  assert.equal(row?.messageCount, 5);
  assert.equal(row?.transient, false);

  const live = await json<Record<string, any>>(call(`/api/sessions/${sessionId}`));
  assert.equal(live.context.messages.length, 4);
  assert.equal(live.context.messages[1].content[0].text, "Hello world");
  assert.equal(live.context.model.modelId, "mock-1");
  assert.equal(live.stats.assistantMessages, 2);
  const firstUser = live.context.entryIds[0];
  const firstReply = live.context.entryIds[1];

  // While pi runs the session, its leaf comes from pi (get_entries), here the last reply.
  assert.equal(live.leafId, live.context.entryIds.at(-1));

  await processes.close(sessionId);
  const fromFile = await json<Record<string, any>>(call(`/api/sessions/${sessionId}`));
  assert.deepEqual(fromFile.context.entryIds, live.context.entryIds, "the file reads as pi held it");
  const page = await json<Record<string, any>>(call(`/api/sessions/${sessionId}/context?before=${firstReply}&tail=10`));
  assert.deepEqual(page.context.entryIds, [firstUser]);

  const found = await json<{ results: { session: { id: string } }[] }>(call("/api/sessions/search?q=turquoise%20kettle"));
  assert.deepEqual(found.results.map((r) => r.session.id), [sessionId]);
});

test("real pi: a warm list of many sessions answers quickly", { skip, timeout: 90_000 }, async (t) => {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const dir = join(home, "agent", "sessions", "--many--");
  mkdirSync(dir, { recursive: true });
  const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
  for (let i = 0; i < 500; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const lines = [{ type: "session", version: 3, id, timestamp: at(i), cwd: home }];
    for (let m = 0; m < 20; m++) lines.push({ type: "message", id: `${i}-${m}`, parentId: m ? `${i}-${m - 1}` : null, timestamp: at(i + m), message: { role: m % 2 ? "assistant" : "user", content: `message ${m} of ${i}` } } as never);
    writeFileSync(join(dir, `${at(i).replace(/[:.]/g, "-")}_${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  }
  const { call } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  const cold = performance.now();
  const first = await json<{ sessions: unknown[] }>(call("/api/sessions"));
  const coldMs = performance.now() - cold;
  assert.ok(first.sessions.length >= 500);
  const warm = performance.now();
  await call("/api/sessions?force=1");
  const warmMs = performance.now() - warm;
  // Pi Web's warm list of the same size took tens of milliseconds (only changed files are read).
  t.diagnostic(`500 sessions: cold ${Math.round(coldMs)} ms, warm ${Math.round(warmMs)} ms`);
  assert.ok(warmMs < 500, `warm list took ${Math.round(warmMs)} ms (cold ${Math.round(coldMs)} ms)`);
});

test("real pi: a session pi has not written yet opens from pi alone", { skip, timeout: 90_000 }, async (t) => {
  const { call } = realPiTestApp(t, [...MODULES], home, join(home, "agent"));
  // pi writes the file with the first reply; until then only pi holds the session.
  const { sessionId } = await json<{ sessionId: string }>(call("/api/agent/new", { cwd: home, type: "ensure_session" }));
  const res = await call(`/api/sessions/${sessionId}`);
  assert.equal(res.status, 200);
  const detail = await json<Record<string, any>>(res);
  assert.equal(detail.filePath, "");
  assert.deepEqual(detail.context.messages, []);
  assert.equal((await call(`/api/sessions/${sessionId}/context`)).status, 200);
  assert.equal((await call("/api/sessions/00000000-0000-4000-8000-00000000dead")).status, 404);
});
