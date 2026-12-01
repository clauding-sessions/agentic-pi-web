import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findSessionFile, readSessionFile, sessionsDir } from "./session-files.ts";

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
