/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// The sidebar's Fork on the fake pi: refusals and the copy's name (from Pi
// Web's fork-route and session-fork tests). pi makes the copy itself; that is
// tested against the real pi in src/fork.integration.test.ts.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import type { SessionInfo } from "@pi2web/session-files";
import { forkName } from "../services/session-fork.ts";
import { sessionsModule } from "../index.ts";

type T = { after(fn: () => unknown): void };
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();

function setup(t: T) {
  const root = mkdtempSync(join(tmpdir(), "p2w-fork-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "sessions", "--w--");
  mkdirSync(dir, { recursive: true });
  const write = (id: string, records: object[], header: object = {}) => {
    const path = join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
    writeFileSync(path, [{ type: "session", version: 3, id, timestamp: at(0), cwd: root, ...header }, ...records].map((r) => JSON.stringify(r)).join("\n") + "\n");
    return path;
  };
  const user = (id: string) => ({ type: "message", id: `${id}-u`, parentId: null, timestamp: at(1), message: { role: "user", content: `hello ${id}` } });
  const { call, processes } = fakePiTestApp([sessionsModule], { PI_CODING_AGENT_DIR: root, P2W_STATE_DIR: join(root, "state") });
  t.after(() => processes.closeAll());
  return { root, write, user, call, processes };
}

test("refusals carry the code the sidebar names", async (t) => {
  const { root, write, user, call, processes } = setup(t);
  const fork = async (id: string, body: object = {}) => {
    const res = await call(`/api/sessions/${id}/fork`, body);
    return { status: res.status, ...((await res.json()) as any) };
  };
  assert.equal((await fork("nope")).code, "not_found");
  assert.equal((await fork("bad id")).status, 400);
  // pi runs it, but has not written it yet.
  await processes.open({ cwd: root, sessionId: "fresh" });
  assert.equal((await fork("fresh")).code, "unsaved");

  write("empty", []);
  assert.equal((await fork("empty")).code, "empty");
  const parent = write("parent", [user("parent")]);
  write("sub", [user("sub"), { type: "custom", id: "m1", parentId: null, timestamp: at(2), customType: "pi-web:subagent", data: { version: 1, parentSessionId: "parent", parentSessionPath: parent, profile: "explore", description: "Look" } }], { parentSession: parent });
  assert.equal((await fork("sub")).code, "subagent");
  write("side", [user("side"), { type: "custom", id: "m2", parentId: null, timestamp: at(2), customType: "pi-web:side", data: { version: 1, parentSessionId: "parent", createdAt: at(2) } }], { parentSession: parent });
  assert.equal((await fork("side")).code, "side");
  // A side chat needs the bridge, which the fake pi has not: the copy is refused, not made without it.
  assert.deepEqual(await fork("parent", { side: true }), { status: 409, code: "side-failed", error: "Copying a session needs pi's bridge, which is not connected." });

  // { cwd }: an absolute folder that exists, and only for a source whose own folder is gone.
  assert.equal((await fork("parent", { cwd: "relative" })).code, "cwd-invalid");
  assert.equal((await fork("parent", { cwd: join(root, "nowhere") })).code, "cwd-invalid");
  const exists = await fork("parent", { cwd: tmpdir() });
  assert.equal(exists.code, "cwd-exists");
  assert.equal(exists.status, 409);
  // A plain Fork of a session whose folder is gone names the folder.
  const gone = join(root, "gone");
  write("orphan", [user("orphan")], { cwd: gone });
  assert.deepEqual(await fork("orphan"), { status: 409, code: "cwd-missing", reason: "cwd-missing", cwd: gone, error: `Directory does not exist: ${gone}` });
  assert.equal(processes.sessions().length, 1, "no refusal started pi");
});

test("the copy is named after the title its source's row shows, plus a suffix", () => {
  const row = (rest: Partial<SessionInfo>): SessionInfo => ({ path: "", id: "abcdefghijklmnop", cwd: "", created: "", modified: "", messageCount: 2, firstMessage: "(no messages)", ...rest });
  assert.equal(forkName(row({ name: "Release notes" }), "3f9a"), "Release notes · 3f9a");
  assert.equal(forkName(row({ firstMessage: "fix the bug" }), "3f9a"), "fix the bug · 3f9a");
  // A fork's own suffix is replaced, not stacked; a user's name that looks like one is kept.
  assert.equal(forkName(row({ name: "Release notes · 1a2b", relation: { kind: "fork" } }), "3f9a"), "Release notes · 3f9a");
  assert.equal(forkName(row({ name: "Weekly sync · 2024" }), "3f9a"), "Weekly sync · 2024 · 3f9a");
  // No name and no user text (a shell-only session): the copy stays unnamed.
  assert.equal(forkName(row({})), undefined);
  // A blank title falls back to the source's id.
  assert.equal(forkName(row({ firstMessage: "   " }), "3f9a"), "abcdefghijkl · 3f9a");
  assert.match(forkName(row({ name: "x" })) ?? "", /^x · [0-9a-f]{4}$/);
});
