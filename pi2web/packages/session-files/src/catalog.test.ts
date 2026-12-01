// The list's reuse rules (from Pi Web's session-reader catalogue tests) and the
// whole-file cache's bounds: a forced list scans, a stale one answers at once
// and refreshes, a change during a scan is never lost.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CACHE_LIMITS, invalidateSessionCache, readSessionCached } from "./cache.ts";
import { SessionCatalog } from "./catalog.ts";

type T = { after(fn: () => unknown): void };

/** pi's session directory (`dir`) with one project folder in it, as pi lays it out. */
function sessionDir(t: T): { dir: string; write(id: string, text?: string): string } {
  const root = mkdtempSync(join(tmpdir(), "p2w-catalog-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "sessions");
  const project = join(dir, "--w--");
  mkdirSync(project, { recursive: true });
  const write = (id: string, text = "hello") => {
    const path = join(project, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
    const lines = [
      { type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd: root },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: text } },
    ];
    writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return path;
  };
  return { dir, write };
}

/** A catalog whose directory lookups are counted: each build asks once. */
function catalog(dir: string): { catalog: SessionCatalog; builds: () => number } {
  let asked = 0;
  return {
    catalog: new SessionCatalog(async () => {
      asked++;
      return dir;
    }),
    builds: () => asked,
  };
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

test("a fresh list is reused without a scan; force scans again", async (t) => {
  const { dir, write } = sessionDir(t);
  write("a");
  const { catalog: c, builds } = catalog(dir);
  const first = await c.list();
  assert.deepEqual(ids(first), ["a"]);
  assert.equal(await c.list(), first, "the same rows");
  assert.equal(await c.list({ allowStale: true }), first, "allowStale reuses a fresh list too");
  assert.equal(builds(), 1);
  write("b");
  assert.deepEqual(ids(await c.list({ force: true })), ["a", "b"]);
  assert.equal(builds(), 2);
});

test("an invalidated list is built again for callers that need it fresh", async (t) => {
  const { dir, write } = sessionDir(t);
  write("a");
  const { catalog: c } = catalog(dir);
  const version = c.version;
  await c.list();
  write("b");
  c.invalidate();
  assert.ok(c.version > version);
  assert.deepEqual(ids(await c.list()), ["a", "b"]);
});

test("allowStale answers from the last build and refreshes in the background", async (t) => {
  const { dir, write } = sessionDir(t);
  write("a");
  const { catalog: c, builds } = catalog(dir);
  await c.list();
  write("b");
  c.invalidate();
  assert.deepEqual(ids(await c.list({ allowStale: true })), ["a"], "the previous rows, at once");
  for (let i = 0; i < 100 && ids(await c.list({ allowStale: true })).length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(ids(await c.list({ allowStale: true })), ["a", "b"], "the refresh landed");
  assert.equal(builds(), 2);
});

test("allowStale without a previous build waits for one", async (t) => {
  const { dir, write } = sessionDir(t);
  write("a");
  const { catalog: c } = catalog(dir);
  assert.deepEqual(ids(await c.list({ allowStale: true })), ["a"]);
});

test("a change during a scan is not lost: the scan runs again before it answers", async (t) => {
  const { dir, write } = sessionDir(t);
  write("a");
  let calls = 0;
  const c: SessionCatalog = new SessionCatalog(async () => {
    calls++;
    // The first build learns of a new session while it runs.
    if (calls === 1) {
      write("b");
      c.invalidate();
    }
    return dir;
  });
  assert.deepEqual(ids(await c.list()), ["a", "b"]);
  assert.equal(calls, 2);
});

test("concurrent callers share one build", async (t) => {
  const { dir, write } = sessionDir(t);
  write("a");
  const { catalog: c, builds } = catalog(dir);
  const [one, two] = await Promise.all([c.list(), c.list()]);
  assert.equal(one, two);
  assert.equal(builds(), 1);
});

test("a deleted or created file moves the version; an append does not; checks run at most once a second", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { dir, write } = sessionDir(t);
  const a = write("a");
  const { catalog: c } = catalog(dir);
  await c.list();
  let version = c.version;
  t.mock.timers.tick(1_001);
  write("a", "hello again, longer now");
  await c.checkMembership();
  assert.equal(c.version, version, "an existing session that changed is not a membership change");
  write("b");
  await c.checkMembership();
  assert.equal(c.version, version, "throttled: the second check within a second reads nothing");
  t.mock.timers.tick(1_001);
  await c.checkMembership();
  assert.ok(c.version > version, "created");
  version = c.version;
  unlinkSync(a);
  t.mock.timers.tick(1_001);
  await c.checkMembership();
  assert.ok(c.version > version, "deleted");
});

test("the whole-file cache keeps at most its count and its byte budget, oldest out first", async (t) => {
  const { write } = sessionDir(t);
  const saved = { ...CACHE_LIMITS };
  t.after(() => {
    Object.assign(CACHE_LIMITS, saved);
    invalidateSessionCache();
  });
  invalidateSessionCache();
  const paths = ["a", "b", "c"].map((id) => write(id));
  CACHE_LIMITS.maxEntries = 2;
  // One after another: the cache's order is the order the reads finish in.
  const a = await readSessionCached(paths[0] as string);
  const b = await readSessionCached(paths[1] as string);
  const c = await readSessionCached(paths[2] as string);
  assert.equal(await readSessionCached(paths[2] as string), c, "the newest stays");
  assert.equal(await readSessionCached(paths[1] as string), b);
  assert.notEqual(await readSessionCached(paths[0] as string), a, "the oldest was dropped by count");

  invalidateSessionCache();
  CACHE_LIMITS.maxEntries = 12;
  const one = await readSessionCached(paths[0] as string);
  // Room for about one file: the next read pushes the first out.
  CACHE_LIMITS.maxTotalBytes = 300;
  await readSessionCached(paths[1] as string);
  assert.notEqual(await readSessionCached(paths[0] as string), one, "the oldest was dropped by size");
});
