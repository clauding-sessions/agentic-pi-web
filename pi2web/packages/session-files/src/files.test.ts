import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findSessionFile, readSessionFile, sessionsDir } from "./files.ts";

function temp(t: { after(fn: () => unknown): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "p2w-files-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const header = (id: string, cwd = "/work") => `${JSON.stringify({ type: "session", version: 3, id, timestamp: "t", cwd })}\n{"type":"message"}\n`;

test("finds a session's file by id and reads its folder from the header", async (t) => {
  const dir = temp(t);
  mkdirSync(join(dir, "--work--"));
  mkdirSync(join(dir, "--other--"));
  writeFileSync(join(dir, "--work--", "2026-01-01T00-00-00-000Z_abc.jsonl"), header("abc"));
  writeFileSync(join(dir, "--other--", "2026-01-02T00-00-00-000Z_xabc.jsonl"), header("xabc"));
  // A file named like the session whose header says otherwise is not it.
  writeFileSync(join(dir, "--other--", "2026-01-03T00-00-00-000Z_def.jsonl"), header("other"));
  writeFileSync(join(dir, "stray_abc.jsonl"), header("abc"));

  assert.deepEqual(await findSessionFile(dir, "abc"), { path: join(dir, "--work--", "2026-01-01T00-00-00-000Z_abc.jsonl"), cwd: "/work" });
  assert.equal((await findSessionFile(dir, "xabc"))?.cwd, "/work");
  assert.equal(await findSessionFile(dir, "def"), undefined);
  assert.equal(await findSessionFile(dir, "nope"), undefined);
  assert.equal(await findSessionFile(join(dir, "missing"), "abc"), undefined);
});

test("the session directory follows pi: environment, then settings, then the agent dir", async (t) => {
  const agent = temp(t);
  const base = { home: "/home/u", piAgentDir: agent, piSessionDir: undefined };
  assert.equal(await sessionsDir(base), join(agent, "sessions"));
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ sessionDir: "~/pi-sessions" }));
  assert.equal(await sessionsDir(base), "/home/u/pi-sessions");
  assert.equal(await sessionsDir({ ...base, piSessionDir: "/env/sessions" }), "/env/sessions");
  writeFileSync(join(agent, "settings.json"), "{ not json");
  assert.equal(await sessionsDir(base), join(agent, "sessions"));
});

test("a session file reads as its header, entries, leaf and latest name", async (t) => {
  const dir = temp(t);
  const lines = [
    JSON.stringify({ type: "session", version: 3, id: "s", timestamp: "t", cwd: "/work" }),
    JSON.stringify({ type: "message", id: "a", parentId: null, message: { role: "user", content: "hi" } }),
    "{not json",
    JSON.stringify({ type: "session_info", id: "b", parentId: "a", name: " First " }),
    JSON.stringify({ type: "session_info", id: "c", parentId: "b", name: "Second" }),
    "",
  ];
  writeFileSync(join(dir, "s.jsonl"), lines.join("\n"));
  const session = await readSessionFile(join(dir, "s.jsonl"));
  assert.equal(session.header.cwd, "/work");
  assert.deepEqual(session.entries.map((e) => e.id), ["a", "b", "c"]);
  assert.equal(session.leafId, "c");
  assert.equal(session.name, "Second");
});

test("one entry by id: only the line that is that entry, also past a read's end", async (t) => {
  const { readSessionEntry } = await import("./files.ts");
  const dir = temp(t);
  const target = "a1b2c3d4";
  const big = "x".repeat(2 * 1024 * 1024);
  const lines = [
    { type: "session", version: 3, id: "s", timestamp: "t", cwd: "/w" },
    { type: "message", id: "00000001", parentId: null, message: { role: "assistant", content: [{ type: "text", text: `"id":"${target}" ${big}` }] } },
  ].map((l) => JSON.stringify(l));
  lines.push(`{"type":"message","id":"${target}", torn`);
  lines.push(JSON.stringify({ type: "message", id: target, parentId: "00000001", message: { role: "toolResult", content: big } }));
  lines.push(JSON.stringify({ type: "message", id: "00000003", parentId: target, message: { role: "user", content: "next" } }));
  writeFileSync(join(dir, "s.jsonl"), `${lines.join("\n")}\n`);
  const entry = await readSessionEntry(join(dir, "s.jsonl"), target);
  assert.equal(entry?.parentId, "00000001");
  assert.equal(await readSessionEntry(join(dir, "s.jsonl"), "ffffffff"), undefined);
});

test("older files are migrated in memory: ids from their place, hookMessage as custom", async (t) => {
  const { readSessionFile } = await import("./files.ts");
  const { readFileSync } = await import("node:fs");
  const dir = temp(t);
  const v1 = [
    { type: "session", id: "old", timestamp: "t", cwd: "/w" },
    { type: "message", message: { role: "user", content: "hi" } },
    { type: "message", message: { role: "hookMessage", content: "from a hook" } },
    { type: "compaction", summary: "s", firstKeptEntryIndex: 2 },
  ].map((l) => JSON.stringify(l)).join("\n");
  writeFileSync(join(dir, "v1.jsonl"), v1);
  const first = await readSessionFile(join(dir, "v1.jsonl"));
  const second = await readSessionFile(join(dir, "v1.jsonl"));
  assert.deepEqual(first.entries.map((e) => e.id), second.entries.map((e) => e.id), "the same ids on every read");
  assert.deepEqual(first.entries.map((e) => e.parentId), [null, first.entries[0]!.id, first.entries[1]!.id]);
  assert.equal(first.entries[1]!.message?.role, "custom");
  assert.equal(first.entries[2]!.firstKeptEntryId, first.entries[1]!.id);
  assert.equal(readFileSync(join(dir, "v1.jsonl"), "utf8"), v1, "the file is never written");
});

test("a header longer than the bound is no header", async (t) => {
  const { readSessionHeader } = await import("./files.ts");
  const dir = temp(t);
  writeFileSync(join(dir, "long.jsonl"), `${JSON.stringify({ type: "session", id: "s", cwd: "/w", pad: "x".repeat(70 * 1024) })}\n`);
  assert.equal(await readSessionHeader(join(dir, "long.jsonl")), undefined);
  writeFileSync(join(dir, "ok.jsonl"), `${JSON.stringify({ type: "session", id: "s", cwd: "/w", pad: "ü".repeat(3000) })}\n`);
  assert.equal((await readSessionHeader(join(dir, "ok.jsonl")))?.id, "s");
});

test("the cache answers until the file changes, and keeps no file over its bound", async (t) => {
  const { appendFileSync } = await import("node:fs");
  const { CACHE_LIMITS, readSessionCached } = await import("./cache.ts");
  const dir = temp(t);
  const path = join(dir, "s.jsonl");
  writeFileSync(path, `${JSON.stringify({ type: "session", version: 3, id: "s", cwd: "/w" })}\n${JSON.stringify({ type: "message", id: "a", parentId: null })}\n`);
  const first = await readSessionCached(path);
  assert.equal(await readSessionCached(path), first, "unchanged: the same read");
  appendFileSync(path, `${JSON.stringify({ type: "message", id: "b", parentId: "a" })}\n`);
  const grown = await readSessionCached(path);
  assert.notEqual(grown, first);
  assert.equal(grown.leafId, "b");
  const limit = CACHE_LIMITS.maxFileBytes;
  CACHE_LIMITS.maxFileBytes = 10;
  t.after(() => (CACHE_LIMITS.maxFileBytes = limit));
  appendFileSync(path, "\n");
  assert.notEqual(await readSessionCached(path), await readSessionCached(path), "too large: read fresh each time");
});
