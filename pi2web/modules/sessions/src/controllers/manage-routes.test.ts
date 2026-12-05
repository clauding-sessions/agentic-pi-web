/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// The sidebar's management routes on the fake pi (from Pi Web's ui-state,
// delete, stats and runtime route tests). Rename goes through pi itself and is
// tested against the real pi in src/sessions.integration.test.ts.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiTestApp } from "@pi2web/server/testing";
import { sessionsModule } from "../index.ts";

type T = { after(fn: () => unknown): void };
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const json = async <R = Record<string, any>>(res: Response | Promise<Response>) => (await res).json() as Promise<R>;

function setup(t: T) {
  const root = mkdtempSync(join(tmpdir(), "p2w-manage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "sessions", "--w--");
  mkdirSync(dir, { recursive: true });
  const write = (id: string, records: object[] = [], header: object = {}) => {
    const path = join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
    const user = { type: "message", id: `${id}-u`, parentId: null, timestamp: at(1), message: { role: "user", content: `hello ${id}` } };
    writeFileSync(path, [{ type: "session", version: 3, id, timestamp: at(0), cwd: root, ...header }, user, ...records].map((r) => JSON.stringify(r)).join("\n") + "\n");
    return path;
  };
  const subagentOf = (parentId: string, parentPath: string) => [
    { type: "custom", id: "m1", parentId: null, timestamp: at(2), customType: "pi-web:subagent", data: { version: 1, parentSessionId: parentId, parentSessionPath: parentPath, profile: "explore", description: "Look" } },
  ];
  const { call, processes } = fakePiTestApp([sessionsModule], { PI_CODING_AGENT_DIR: root, P2W_STATE_DIR: join(root, "state") });
  t.after(() => processes.closeAll());
  const header = (path: string) => JSON.parse(readFileSync(path, "utf8").split("\n")[0] as string);
  return { root, dir, write, subagentOf, call, processes, header };
}

test("ui-state: empty at first, a pin is stored and read back, the running poll carries its revision", async (t) => {
  const { call } = setup(t);
  assert.deepEqual((await json(call("/api/sessions/ui-state"))).state, { version: 1, revision: 0, sessions: {}, projects: {} });
  assert.equal((await json(call("/api/agent/running"))).sessionUiStateRevision, 0);

  const pinned = await call("/api/sessions/ui-state", { action: "set", ids: ["aaa"], pinned: true });
  assert.equal(pinned.status, 200);
  assert.equal(pinned.headers.get("cache-control"), "no-store");
  const { state } = await json(pinned);
  assert.equal(state.revision, 1);
  assert.equal(typeof state.sessions.aaa.pinnedAt, "number");
  assert.deepEqual((await json(call("/api/sessions/ui-state"))).state, state);
  assert.equal((await json(call("/api/agent/running"))).sessionUiStateRevision, 1);

  const archived = await json(call("/api/sessions/ui-state", { action: "set", ids: ["aaa"], archived: true }));
  assert.equal(archived.state.sessions.aaa.pinnedAt, undefined, "pin and archive exclude each other");
  const named = await json(call("/api/sessions/ui-state", { action: "rename-project", projectKey: "/p", name: "  Thermal  " }));
  assert.deepEqual(named.state.projectNames, { "/p": "Thermal" });
});

test("ui-state: invalid and non-JSON requests are refused without writing", async (t) => {
  const { call, root } = setup(t);
  const refused = [
    { action: "nope" },
    { action: "set", ids: ["../a"], pinned: true },
    { action: "set", ids: ["a"], pinned: true, archived: true },
    { action: "rename-project", projectKey: "/p", name: "a\nb" },
  ];
  for (const body of refused) assert.equal((await call("/api/sessions/ui-state", body)).status, 400, JSON.stringify(body));
  const form = await call("/api/sessions/ui-state", undefined, "POST", { "content-type": "text/plain" });
  assert.equal(form.status, 415);
  assert.equal(existsSync(join(root, "state", "session-ui-state.json")), false);
});

test("ui-state: a project name with no room left is refused, and nothing is written", async (t) => {
  const { call, root } = setup(t);
  const projectNames = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`/p${i}`, `P${i}`]));
  mkdirSync(join(root, "state"), { recursive: true });
  const path = join(root, "state", "session-ui-state.json");
  writeFileSync(path, JSON.stringify({ version: 1, revision: 2, sessions: {}, projects: {}, projectNames }));
  const res = await call("/api/sessions/ui-state", { action: "rename-project", projectKey: "/new", name: "New" });
  assert.equal(res.status, 409);
  assert.match((await json(res)).error, /No room/);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).revision, 2);
});

test("delete: a session goes with its subagents, its pins are forgotten, what stays is re-pointed", async (t) => {
  const { call, write, subagentOf, header } = setup(t);
  const grand = write("grand");
  const parent = write("parent", [], { parentSession: grand });
  const child = write("child", subagentOf("parent", parent), { parentSession: parent });
  const fork = write("fork", [], { parentSession: parent });
  await call("/api/sessions/ui-state", { action: "set", ids: ["parent", "fork"], pinned: true });

  const res = await call("/api/sessions/parent", undefined, "DELETE");
  assert.equal(res.status, 200);
  assert.equal(existsSync(parent), false);
  assert.equal(existsSync(child), false, "the subagent went with it");
  assert.equal(header(fork).parentSession, grand, "the fork points at the nearest ancestor left");
  const { state } = await json(call("/api/sessions/ui-state"));
  assert.deepEqual(Object.keys(state.sessions), ["fork"]);
  const ids = (await json<{ sessions: { id: string }[] }>(call("/api/sessions"))).sessions.map((s) => s.id).sort();
  assert.deepEqual(ids, ["fork", "grand"]);

  assert.equal((await call("/api/sessions/parent", undefined, "DELETE")).status, 404);
  assert.equal((await call("/api/sessions/a%20b", undefined, "DELETE")).status, 400);
});

test("delete: a fork loses its parent when none of its ancestors stays", async (t) => {
  const { call, write, header } = setup(t);
  const a = write("a");
  const b = write("b", [], { parentSession: a });
  const c = write("c", [], { parentSession: b });
  const res = await json(call("/api/sessions/delete", { ids: ["a", "b"] }));
  assert.deepEqual(res.deleted.sort(), ["a", "b"]);
  assert.equal("parentSession" in header(c), false);
});

test("delete many: running families are kept and reported, unknown ids as missing", async (t) => {
  const { call, write, processes, root } = setup(t);
  write("idle");
  const busy = write("busy");
  const proc = await processes.open({ sessionFile: busy, cwd: root, sessionId: "busy" });
  proc.running = true;
  const res = await call("/api/sessions/delete", { ids: ["idle", "busy", "gone"] });
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await json(res), { deleted: ["idle"], missing: ["gone"], running: ["busy"] });
  assert.equal(existsSync(busy), true);
  assert.ok(processes.get("busy"), "the run was not stopped");

  for (const body of [{}, { ids: [] }, { ids: ["../x"] }, { ids: Array.from({ length: 501 }, (_, i) => `s${i}`) }]) {
    assert.equal((await call("/api/sessions/delete", body)).status, 400, JSON.stringify(body).slice(0, 80));
  }
});

test("delete: a session only pi holds (no file yet) stops its pi", async (t) => {
  const { call, processes, root } = setup(t);
  await processes.open({ cwd: root, sessionId: "00000000-0000-4000-8000-000000000001" });
  const res = await call("/api/sessions/00000000-0000-4000-8000-000000000001", undefined, "DELETE");
  assert.equal(res.status, 200);
  assert.equal(processes.get("00000000-0000-4000-8000-000000000001"), undefined);
});

test("stats: each session's tokens, cost, tool calls, time and settings; unknown ids left out", async (t) => {
  const { call, write } = setup(t);
  write("s1", [
    { type: "model_change", id: "mc", parentId: "s1-u", timestamp: at(2), provider: "p", modelId: "m" },
    { type: "thinking_level_change", id: "tl", parentId: "mc", timestamp: at(3), thinkingLevel: "high" },
    {
      type: "message", id: "a1", parentId: "tl", timestamp: at(5),
      message: { role: "assistant", provider: "p", model: "m", stopReason: "stop", content: [{ type: "toolCall", id: "c", name: "read", arguments: {} }], usage: { input: 10, output: 5, cacheRead: 1, cacheWrite: 0, totalTokens: 16, cost: { total: 0.5 } } },
    },
  ]);
  const { stats } = await json(call("/api/sessions/stats", { ids: ["s1", "nope"] }));
  assert.deepEqual(Object.keys(stats), ["s1"]);
  assert.equal(stats.s1.cost, 0.5);
  assert.equal(stats.s1.toolCalls, 1);
  assert.equal(stats.s1.tokens.input, 10);
  assert.equal(typeof stats.s1.totalActiveMs, "number");
  assert.deepEqual(stats.s1.model, { provider: "p", modelId: "m" });
  assert.equal(stats.s1.thinkingLevel, "high");
  assert.equal((await call("/api/sessions/stats", { ids: [] })).status, 400);
  assert.equal((await call("/api/sessions/stats", { ids: Array.from({ length: 201 }, (_, i) => `s${i}`) })).status, 400);
});
