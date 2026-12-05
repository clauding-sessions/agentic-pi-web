/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { sessionsModule } from "../index.ts";

type T = { after(fn: () => unknown): void };
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** A session directory: `aaa` (named, with thinking and an image), `bbb` forked from it, `ccc` a finished subagent of it. */
function sessions(t: T) {
  const root = mkdtempSync(join(tmpdir(), "p2w-sessions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "sessions", "--w--");
  mkdirSync(dir, { recursive: true });
  const write = (id: string, records: object[], header: object = {}) => {
    const path = join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
    writeFileSync(path, [{ type: "session", version: 3, id, timestamp: at(0), cwd: root, ...header }, ...records].map((r) => JSON.stringify(r)).join("\n") + "\n");
    return path;
  };
  const a = write("aaa", [
    { type: "message", id: "u1", parentId: null, timestamp: at(1), message: { role: "user", content: "find the needle please" } },
    { type: "message", id: "a1", parentId: "u1", timestamp: at(2), message: { role: "assistant", stopReason: "toolUse", content: [{ type: "thinking", thinking: "long thought\nsecond line" }, { type: "toolCall", id: "c1", name: "shot", arguments: {} }], usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.25 } } } },
    { type: "message", id: "r1", parentId: "a1", timestamp: at(3), message: { role: "toolResult", toolCallId: "c1", content: [{ type: "image", data: PNG, mimeType: "image/png" }, { type: "image", data: PNG, mimeType: "image/svg+xml" }] } },
    { type: "message", id: "a2", parentId: "r1", timestamp: at(4), message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] } },
    { type: "session_info", id: "n1", parentId: "a2", timestamp: at(5), name: "Needle hunt" },
  ]);
  write("bbb", [{ type: "message", id: "u1", parentId: null, timestamp: at(6), message: { role: "user", content: "forked" } }], { parentSession: a });
  write("ccc", [
    { type: "custom", id: "m1", parentId: null, timestamp: at(7), customType: "pi-web:subagent", data: { version: 1, parentSessionId: "aaa", parentSessionPath: a, profile: "explore", description: "Look around" } },
    { type: "message", id: "u1", parentId: "m1", timestamp: at(8), message: { role: "user", content: "task" } },
    { type: "custom", id: "m2", parentId: "u1", timestamp: at(9), customType: "pi-web:subagent-result", data: { status: "completed", result: "ok" } },
  ], { parentSession: a });
  return { root, dir, write };
}

function app(t: T, root: string) {
  const { call, processes } = fakePiTestApp([sessionsModule], { PI_CODING_AGENT_DIR: root, P2W_STATE_DIR: join(root, "state") });
  t.after(() => processes.closeAll());
  return { call, processes };
}

const json = async <R = Record<string, unknown>>(res: Response | Promise<Response>) => (await res).json() as Promise<R>;

test("the list: rows with names, first messages, projects and relations, newest first", async (t) => {
  const { root } = sessions(t);
  const { call } = app(t, root);
  const summary = await json<{ sessions: { id: string; detailsPending?: boolean }[] }>(call("/api/sessions?summary=1"));
  assert.ok(summary.sessions.every((s) => s.detailsPending), "a first paint reads headers only");
  const list = await json<{ sessions: Record<string, unknown>[]; sessionListVersion: number; runningSessionIds: string[] }>(call("/api/sessions"));
  assert.deepEqual(list.sessions.map((s) => s.id), ["ccc", "bbb", "aaa"]);
  const [c, b, a] = list.sessions;
  assert.equal(a?.name, "Needle hunt");
  assert.equal(a?.firstMessage, "find the needle please");
  assert.equal(a?.messageCount, 4);
  assert.equal(a?.projectRoot, root);
  assert.deepEqual(b?.relation, { kind: "fork", originSessionId: "aaa" });
  assert.deepEqual(c?.relation, { kind: "subagent", parentSessionId: "aaa", profile: "explore", description: "Look around", status: "completed" });
  assert.equal(typeof list.sessionListVersion, "number");
  assert.deepEqual(list.runningSessionIds, []);
});

test("a session: its first page, tree, totals and info; older pages; deferred bodies", async (t) => {
  const { root } = sessions(t);
  const { call } = app(t, root);
  const detail = await json<Record<string, any>>(call("/api/sessions/aaa?tail=2&deferThinking=1&deferMedia=1"));
  assert.equal(detail.leafId, "n1");
  assert.deepEqual(detail.context.entryIds, ["a1", "r1", "a2"]);
  assert.equal(detail.context.hasMore, true);
  assert.equal(detail.context.messages[0].content[0].thinking, "long thought", "thinking deferred to its first line");
  assert.equal(detail.context.messages[0].content[0].deferred, true);
  const images = detail.context.messages[1].content;
  assert.equal(images[0].source.url, "/api/sessions/aaa/entries/r1/tool-result-image?blockIndex=0");
  assert.equal(detail.stats.cost, 0.25);
  assert.equal(detail.stats.toolCalls, 1);
  assert.equal(detail.info.name, "Needle hunt");
  assert.equal(detail.tree.length, 1);
  assert.equal(typeof detail.snapshotRevision, "string");
  assert.equal(detail.totalActiveMs, 3000);

  const summaryTree = await json<Record<string, any>>(call("/api/sessions/aaa?tree=summary"));
  assert.equal(summaryTree.treeFormat, "summary");
  const shown = JSON.stringify(summaryTree.tree);
  assert.ok(!shown.includes("long thought") && !shown.includes(PNG), "no bodies in a summary tree, only short previews");

  const older = await json<Record<string, any>>(call("/api/sessions/aaa/context?before=a1&tail=5"));
  assert.deepEqual(older.context.entryIds, ["u1"]);
  assert.equal(older.before, "a1");
  assert.equal(older.leafId, "n1");

  assert.deepEqual(await json(call("/api/sessions/aaa/entries/a1/thinking?blockIndex=0")), { thinking: "long thought\nsecond line" });
  const image = await call("/api/sessions/aaa/entries/r1/tool-result-image?blockIndex=0");
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.equal(image.headers.get("x-content-type-options"), "nosniff");
  assert.equal(Buffer.from(await image.arrayBuffer()).toString("base64"), PNG);
  assert.equal((await call("/api/sessions/aaa/entries/r1/tool-result-image?blockIndex=1")).status, 415, "no SVG");
  assert.equal((await call("/api/sessions/aaa/entries/a1/thinking?blockIndex=1")).status, 404);
  assert.equal((await call("/api/sessions/aaa/entries/a1/thinking?blockIndex=x")).status, 400);
  assert.equal((await call("/api/sessions/missing")).status, 404);
  assert.equal((await call("/api/sessions/..")).status, 404, "never a path: Hono's router resolves it first");
  assert.equal((await call("/api/sessions/a%2Fb")).status, 400);
});

test("search: a message's words, with the entry to reveal", async (t) => {
  const { root } = sessions(t);
  const { call } = app(t, root);
  await call("/api/sessions");
  const found = await json<{ results: { session: { id: string }; entryId?: string; match: string }[] }>(call("/api/sessions/search?q=needle"));
  assert.deepEqual(found.results.map((r) => [r.session.id, r.entryId, r.match]), [["aaa", "u1", "needle"]]);
  assert.equal((await call(`/api/sessions/search?q=${"x".repeat(201)}`)).status, 400);
});

test("running: busy sessions, those waiting for an answer, and a version that follows the files", async (t) => {
  const { root, write } = sessions(t);
  const { call, processes } = app(t, root);
  const proc = await processes.open({ cwd: root, sessionId: "live" });
  const idle = await json<Record<string, unknown>>(call("/api/agent/running"));
  assert.deepEqual(idle.runningSessionIds, []);
  assert.equal(typeof idle.serverNow, "number");
  const list = await json<{ sessions: { id: string; transient?: boolean }[] }>(call("/api/sessions"));
  assert.deepEqual(list.sessions.find((s) => s.id === "live")?.transient, true, "a session pi runs before its file exists");
  await proc.client.request({ type: "hold" });
  void proc.client.request({ type: "ask" }).catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  const busy = await json<Record<string, unknown>>(call("/api/agent/running"));
  assert.deepEqual(busy.runningSessionIds, ["live"]);
  assert.deepEqual(busy.awaitingInputSessionIds, ["live"]);

  // Another pi process creates a session: the next check after a second moves the version.
  const before = busy.sessionListVersion as number;
  write("ddd", []);
  await new Promise((r) => setTimeout(r, 1_100));
  await call("/api/agent/running");
  await new Promise((r) => setTimeout(r, 50));
  const after = await json<Record<string, unknown>>(call("/api/agent/running"));
  assert.ok((after.sessionListVersion as number) > before);
});

test("the list and a session are gzipped for a client that accepts it; images are not", async (t) => {
  const { root } = sessions(t);
  const { call } = app(t, root);
  const gzip = { "accept-encoding": "gzip" };
  for (const path of ["/api/sessions?force=1", "/api/sessions/aaa"]) {
    const res = await call(path, undefined, "GET", gzip);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-encoding"), "gzip", path);
    assert.match(res.headers.get("vary") ?? "", /accept-encoding/i);
  }
  const plain = await call("/api/sessions/aaa");
  assert.equal(plain.headers.get("content-encoding"), null);
  assert.equal((await json(plain)).sessionId, "aaa");
  const image = await call("/api/sessions/aaa/entries/r1/tool-result-image?blockIndex=0", undefined, "GET", gzip);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-encoding"), null);
});

test("pi's notices settings put cache-miss notices on the history's messages and change the snapshot", async (t) => {
  const { root, write } = sessions(t);
  const u = (input: number, cacheWrite: number) => ({ input, output: 1, cacheRead: 0, cacheWrite, cost: { input: input * 3e-6, output: 0, cacheRead: 0, cacheWrite: cacheWrite * 3.75e-6, total: 0.1 } });
  write("ddd", [
    { type: "message", id: "u1", parentId: null, timestamp: at(10), message: { role: "user", content: "one" } },
    { type: "message", id: "a1", parentId: "u1", timestamp: at(11), message: { role: "assistant", provider: "p", model: "m", timestamp: Date.parse(at(11)), stopReason: "stop", content: [{ type: "text", text: "x" }], usage: u(100, 60_000) } },
    { type: "message", id: "u2", parentId: "a1", timestamp: at(12), message: { role: "user", content: "two" } },
    { type: "message", id: "a2", parentId: "u2", timestamp: at(13), message: { role: "assistant", provider: "p", model: "m", timestamp: Date.parse(at(13)), stopReason: "stop", content: [{ type: "text", text: "y" }], usage: u(62_000, 0) } },
  ]);
  const { call } = app(t, root);
  const read = () => json<any>(call("/api/sessions/ddd"));
  const before = await read();
  assert.equal(before.context.messages.some((m: any) => m.transcriptNotices), false);
  writeFileSync(join(root, "settings.json"), JSON.stringify({ notices: { cacheMisses: true } }));
  const after = await read();
  const notices = after.context.messages.at(-1).transcriptNotices;
  assert.equal(notices?.[0]?.kind, "cache_miss");
  assert.notEqual(after.snapshotRevision, before.snapshotRevision);
  const page = await json<any>(call("/api/sessions/ddd/context"));
  assert.equal(page.context.messages.at(-1).transcriptNotices?.[0]?.kind, "cache_miss");
});

test("a subagent whose file says running reads interrupted while no run is going, running while one is", async (t) => {
  const { root, write, dir } = sessions(t);
  write("ddd", [
    { type: "custom", id: "m1", parentId: null, timestamp: at(10), customType: "pi-web:subagent", data: { version: 1, parentSessionId: "aaa", parentSessionPath: join(dir, "a"), profile: "explore", description: "Cut off" } },
    { type: "custom", id: "m2", parentId: "m1", timestamp: at(11), customType: "pi-web:subagent-status", data: { version: 1, status: "running" } },
  ], { parentSession: join(dir, "2026-01-01T00-00-00-000Z_aaa.jsonl") });
  const { call, processes } = app(t, root);
  const status = async () => (await json<{ sessions: { id: string; relation?: { status?: string } }[] }>(call("/api/sessions"))).sessions.find((s) => s.id === "ddd")?.relation?.status;
  assert.equal(await status(), "interrupted");
  processes.activeSubagents = () => [{ sessionId: "ddd", parentSessionId: "aaa" }];
  assert.equal(await status(), "running");
  assert.deepEqual((await json<{ subagentsActiveSessionIds: string[] }>(call("/api/agent/running"))).subagentsActiveSessionIds, ["aaa"]);
});
