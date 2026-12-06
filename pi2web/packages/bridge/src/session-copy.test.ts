// The copy request's checks and choices (session-copy.ts) on a stand-in for
// pi's SessionManager; src/fork.integration.test.ts copies with the real pi.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { copySessionBranch } from "./session-copy.ts";

type Entry = { id: string; type: string; parentId: string | null; message?: { role: string; content: unknown } };

function fakeSdk(dir: string, entries: Entry[], calls: string[]) {
  const manager = (cwd: string, writes: boolean) => {
    let file: string | undefined;
    return {
      getEntry: (id: string) => entries.find((e) => e.id === id),
      getLeafId: () => entries.at(-1)?.id ?? null,
      getCwd: () => cwd,
      getSessionId: () => "copy-id",
      getSessionFile: () => file,
      getSessionDir: () => dir,
      getHeader: () => ({ type: "session", id: "copy-id", cwd }),
      getEntries: () => entries,
      createBranchedSession(leafId: string) {
        calls.push(`branch ${leafId}`);
        file = join(dir, "copy.jsonl");
        if (writes) writeFileSync(file, "{}\n");
        return file;
      },
      newSession(options?: { parentSession?: string }) {
        calls.push(`new ${options?.parentSession}`);
        file = join(dir, "empty.jsonl");
        return file;
      },
      appendSessionInfo: (name: string) => (calls.push(`name ${name}`), "n"),
    };
  };
  return async () => ({
    VERSION: "1.8.0",
    SessionManager: {
      open: (_path: string, _dir?: string, cwd?: string) => manager(cwd ?? "/project", entries.some((e) => e.type === "message" && e.message?.role === "assistant")),
      create: (cwd: string) => manager(cwd, false),
    },
  });
}

const user = (id: string, parentId: string | null, text: string): Entry => ({ id, type: "message", parentId, message: { role: "user", content: [{ type: "text", text }] } });
const assistant = (id: string, parentId: string): Entry => ({ id, type: "message", parentId, message: { role: "assistant", content: "ok" } });

test("a copy ends at the entry asked, or before a message of the user's, whose text comes back", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-copy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "source.jsonl");
  writeFileSync(file, "{}\n");
  const calls: string[] = [];
  const load = fakeSdk(dir, [{ id: "m0", type: "model_change", parentId: null }, user("u1", "m0", "hi"), assistant("a1", "u1"), user("u2", "a1", "again"), assistant("a2", "u2")], calls);

  assert.deepEqual(await copySessionBranch({ file, position: "before", entryId: "u2" }, load), { sessionId: "copy-id", file: join(dir, "copy.jsonl"), text: "again" });
  assert.deepEqual(await copySessionBranch({ file, position: "at", entryId: null, name: "Copy" }, load), { sessionId: "copy-id", file: join(dir, "copy.jsonl") });
  assert.deepEqual(calls, ["branch a1", "branch a2", "name Copy"]);
  await assert.rejects(copySessionBranch({ file, position: "before", entryId: "a1" }, load), /Only a message of yours/);
  await assert.rejects(copySessionBranch({ file, position: "at", entryId: "nope" }, load), /not in this session/);
  for (const bad of [{ file: "relative.jsonl", position: "at", entryId: null }, { file, position: "before", entryId: null }, { file, position: "at", entryId: "../x" }, { file, position: "sideways", entryId: null }, { file, position: "at", entryId: null, cwd: "rel" }]) {
    await assert.rejects(copySessionBranch(bad, load), /Invalid copy request/);
  }
  await assert.rejects(copySessionBranch({ file: join(dir, "missing.jsonl"), position: "at", entryId: null }, load), /not been saved/);
});

test("a fork from the first message: the copy pi would write only later is written now, naming its parent", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-copy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "source.jsonl");
  writeFileSync(file, "{}\n");
  const calls: string[] = [];
  // Only the model change before the first message: nothing pi writes yet.
  const load = fakeSdk(dir, [{ id: "m0", type: "model_change", parentId: null }, user("u1", "m0", "hi")], calls);
  const copy = await copySessionBranch({ file, position: "before", entryId: "u1" }, load);
  assert.equal(copy.text, "hi");
  assert.equal(readFileSync(copy.file, "utf8").split("\n").filter(Boolean).length, 3, "the header and the branch's entries");
  // A source whose first entry is the message: an empty session that names the source.
  const bare = fakeSdk(dir, [user("u1", null, "hi")], calls);
  const empty = await copySessionBranch({ file, position: "before", entryId: "u1" }, bare);
  assert.ok(existsSync(empty.file));
  assert.deepEqual(calls.at(-1), `new ${file}`);
});
