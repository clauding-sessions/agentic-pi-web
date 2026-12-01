// The sidebar state file (from Pi Web's session-ui-state tests): private,
// atomic, revisioned, a corrupt file set aside, writes in order, a lock
// another process holds reported, deleted sessions forgotten.
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { UiStateLockedError, UiStateStore } from "./ui-state-store.ts";

/** The store under test; each test's fixture makes a fresh one. */
let store;
let warnings = [];

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), "p2w-ui-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // The state directory; nothing in it exists until the first write.
  const agentDir = join(root, "state");
  warnings = [];
  store = new UiStateStore(agentDir, { warn: (message) => warnings.push(message) });
  const path = store.path;
  return {
    agentDir,
    path,
    readFile: () => JSON.parse(fs.readFileSync(path, "utf8")),
    write: (value) => {
      fs.mkdirSync(agentDir, { recursive: true });
      fs.writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
    },
  };
}

/** The warnings the current store logged. */
function quietWarnings() {
  return warnings;
}

test("the file lives in the state directory, never beside pi's files", async (t) => {
  const { agentDir, path } = fixture(t);
  assert.equal(path, join(agentDir, "session-ui-state.json"));
});

test("a missing file reads as empty without creating anything", async (t) => {
  const { agentDir } = fixture(t);
  assert.deepEqual((await store.read()), { version: 1, revision: 0, sessions: {}, projects: {} });
  assert.equal((await store.revision()), 0);
  assert.equal(fs.existsSync(agentDir), false);
});

test("updates write a private file, bump the revision only on change, and keep unknown fields", async (t) => {
  const { path, readFile, write } = fixture(t);
  write({ version: 1, revision: 4, futureField: { a: 1 }, sessions: { old: { archivedAt: 1 } }, projects: {} });
  assert.equal((await store.revision()), 4);

  const pinned = await store.update({ action: "set", ids: ["s1"], pinned: true });
  assert.equal(pinned.revision, 5);
  assert.equal(typeof pinned.sessions.s1.pinnedAt, "number");
  if (process.platform !== "win32") assert.equal(fs.statSync(path).mode & 0o777, 0o600);
  const stored = readFile();
  assert.deepEqual(stored.futureField, { a: 1 });
  assert.equal(stored.revision, 5);
  assert.deepEqual(stored.sessions.old, { archivedAt: 1 });
  assert.ok(fs.readFileSync(path, "utf8").endsWith("}\n"));
  assert.equal((await store.revision()), 5);

  const mtime = fs.statSync(path).mtimeMs;
  const same = await store.update({ action: "set", ids: ["s1"], pinned: true });
  assert.equal(same.revision, 5);
  assert.equal(same.sessions.s1.pinnedAt, pinned.sessions.s1.pinnedAt);
  assert.equal(fs.statSync(path).mtimeMs, mtime, "no write without a change");
  assert.deepEqual((await store.read()), same);
});

test("reads are copies: changing one never reaches the cache", async (t) => {
  fixture(t);
  await store.update({ action: "set", ids: ["s1"], archived: true });
  const first = (await store.read());
  first.sessions.s1.archivedAt = 0;
  first.sessions.extra = { pinnedAt: 1 };
  const second = (await store.read());
  assert.notEqual(second.sessions.s1.archivedAt, 0);
  assert.equal(second.sessions.extra, undefined);
});

test("the revision tracks writes by another process", async (t) => {
  const { write, path } = fixture(t);
  write({ version: 1, revision: 1, sessions: {}, projects: {} });
  assert.equal((await store.revision()), 1);
  // Same size and possibly the same mtime: the replace still gives a new inode.
  const temp = `${path}.tmp-test`;
  fs.writeFileSync(temp, JSON.stringify({ version: 1, revision: 2, sessions: {}, projects: {} }));
  fs.renameSync(temp, path);
  assert.equal((await store.revision()), 2);
  fs.rmSync(path);
  assert.equal((await store.revision()), 0);
});

test("a corrupt file reads as empty and is set aside, not overwritten, on the next write", async (t) => {
  const { agentDir, path, readFile, write } = fixture(t);
  const warnings = quietWarnings(t);
  write({ version: 1, revision: 8, sessions: { a: { pinnedAt: 1 } }, projects: {} });
  assert.equal((await store.revision()), 8);
  write("{ not json");
  assert.deepEqual((await store.read()).sessions, {});
  assert.equal((await store.revision()), 0);
  assert.equal(fs.readFileSync(path, "utf8"), "{ not json", "reads never rewrite");

  const next = await store.update({ action: "set", ids: ["b"], archived: true });
  assert.deepEqual(Object.keys(next.sessions), ["b"]);
  assert.equal(next.revision, 10, "last seen revision + 1 for the reset, + 1 for the change");
  assert.equal(readFile().revision, 10);
  const backups = fs.readdirSync(agentDir).filter((name) => name.startsWith("session-ui-state.json.corrupt-"));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(join(agentDir, backups[0]), "utf8"), "{ not json");
  assert.ok(warnings.some((line) => line.includes(backups[0])));
});

test("a file of another shape is set aside even when the change itself is a no-op", async (t) => {
  const { agentDir, readFile, write } = fixture(t);
  quietWarnings(t);
  write({ version: 2, revision: 3, sessions: {} });
  const next = await store.update({ action: "set", ids: ["x"], pinned: false });
  assert.equal(next.revision, 1);
  assert.deepEqual(readFile(), { version: 1, revision: 1, sessions: {}, projects: {} });
  assert.equal(fs.readdirSync(agentDir).filter((name) => name.includes(".corrupt-")).length, 1);
});

test("the project order survives a round trip, once, and is not written while empty", async (t) => {
  const { readFile, write } = fixture(t);
  await store.update({ action: "set", ids: ["s1"], pinned: true });
  assert.equal("projectOrder" in readFile(), false, "no empty field in the file");

  const added = await store.update({ action: "add-projects", keys: ["/b", "/a"] });
  assert.deepEqual(added.projectOrder, ["/b", "/a"]);
  assert.deepEqual(readFile().projectOrder, ["/b", "/a"]);
  const moved = await store.update({ action: "move-project", projectKey: "/a", anchorKey: "/b", position: "before", add: [] });
  assert.equal(moved.revision, added.revision + 1);
  assert.deepEqual((await store.read()).projectOrder, ["/a", "/b"]);
  const same = await store.update({ action: "add-projects", keys: ["/a"] });
  assert.equal(same.revision, moved.revision, "adding a key it has is no write");

  // A known field: never kept a second time as an unknown one for a newer build.
  write({ ...readFile(), futureField: 1 });
  await store.update({ action: "set", ids: ["s2"], pinned: true });
  const text = fs.readFileSync(store.path, "utf8");
  assert.equal(text.match(/"projectOrder"/g).length, 1);
  assert.equal(readFile().futureField, 1);
});

test("a malformed project order reads as none without setting the file aside", async (t) => {
  const { agentDir, readFile, write } = fixture(t);
  const warnings = quietWarnings(t);
  write({ version: 1, revision: 2, sessions: { a: { pinnedAt: 1 } }, projects: {}, projectOrder: "not a list" });
  const read = (await store.read());
  assert.deepEqual(read.sessions, { a: { pinnedAt: 1 } });
  assert.equal("projectOrder" in read, false);
  const next = await store.update({ action: "add-projects", keys: ["/p"] });
  assert.equal(next.revision, 3);
  assert.deepEqual(readFile().projectOrder, ["/p"]);
  assert.deepEqual(readFile().sessions, { a: { pinnedAt: 1 } }, "pins kept");
  assert.equal(fs.readdirSync(agentDir).filter((name) => name.includes(".corrupt-")).length, 0);
  assert.deepEqual(warnings, []);
});

test("project names survive a round trip, once, and are not written while empty", async (t) => {
  const { agentDir, readFile, write } = fixture(t);
  const warnings = quietWarnings(t);
  // A file from before names existed loads as it was.
  const old = { version: 1, revision: 3, sessions: { a: { pinnedAt: 1 } }, projects: { "/p": { pinnedAt: 2, root: "/p" } }, projectOrder: ["/p"] };
  write(old);
  assert.deepEqual((await store.read()), old);

  const named = await store.update({ action: "rename-project", projectKey: "/p", name: "Thermal Models" });
  assert.equal(named.revision, 4);
  assert.deepEqual(readFile(), { ...old, revision: 4, projectNames: { "/p": "Thermal Models" } }, "pins and order untouched");
  const same = await store.update({ action: "rename-project", projectKey: "/p", name: "Thermal Models" });
  assert.equal(same.revision, 4, "the same name is no write");

  // A known field: never kept a second time as an unknown one for a newer build.
  write({ ...readFile(), futureField: 1 });
  await store.update({ action: "rename-project", projectKey: "/q", name: "热模型" });
  const text = fs.readFileSync(store.path, "utf8");
  assert.equal(text.match(/"projectNames"/g).length, 1);
  assert.deepEqual(readFile().projectNames, { "/p": "Thermal Models", "/q": "热模型" });
  assert.equal(readFile().futureField, 1);

  await store.update({ action: "rename-project", projectKey: "/p", name: null });
  await store.update({ action: "rename-project", projectKey: "/q", name: null });
  assert.equal("projectNames" in readFile(), false, "no empty field in the file");
  assert.deepEqual(readFile().projects, old.projects);

  // Malformed names read as none, and are no reason to set the file aside.
  write({ ...readFile(), projectNames: ["not", "a", "map"] });
  assert.equal("projectNames" in (await store.read()), false);
  const next = await store.update({ action: "rename-project", projectKey: "/p", name: "P" });
  assert.deepEqual(readFile().projectNames, { "/p": "P" });
  assert.deepEqual(next.sessions, old.sessions);
  assert.equal(fs.readdirSync(agentDir).filter((name) => name.includes(".corrupt-")).length, 0);
  assert.deepEqual(warnings, []);
});

test("a removed file restarts from the last revision seen", async (t) => {
  const { path } = fixture(t);
  await store.update({ action: "set", ids: ["a"], pinned: true });
  await store.update({ action: "set", ids: ["b"], pinned: true });
  fs.rmSync(path);
  const next = await store.update({ action: "set", ids: ["c"], pinned: true });
  assert.equal(next.revision, 3);
  assert.deepEqual(Object.keys(next.sessions), ["c"]);
});

test("writes from one process are applied in order", async (t) => {
  fixture(t);
  const results = await Promise.all([
    store.update({ action: "set", ids: ["a"], archived: true }),
    store.update({ action: "restore", entries: [{ id: "a", pinnedAt: null, archivedAt: null }] }),
    store.update({ action: "set", ids: ["b"], pinned: true }),
    store.update({ action: "pin-project", projectKey: "/p", root: "/p", pinned: true }),
  ]);
  assert.deepEqual(results.map((state) => state.revision), [1, 2, 3, 4]);
  const final = (await store.read());
  assert.equal(final.sessions.a, undefined);
  assert.equal(typeof final.sessions.b.pinnedAt, "number");
  assert.equal(final.projects["/p"].root, "/p");
});

test("a lock held by another process is reported as locked", async (t) => {
  const { agentDir, path } = fixture(t);
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(`${path}.lock`);
  await assert.rejects(
    store.update({ action: "set", ids: ["a"], pinned: true }),
    (error) => error instanceof UiStateLockedError,
  );
  assert.equal(fs.existsSync(path), false);
  fs.rmdirSync(`${path}.lock`);
  assert.equal((await store.update({ action: "set", ids: ["a"], pinned: true })).revision, 1);
});

test("forget removes the given sessions and skips the lock when none is present", async (t) => {
  const { agentDir, path, readFile } = fixture(t);
  await store.forget(["a"]);
  assert.equal(fs.existsSync(agentDir), false, "nothing created for a session without state");

  await store.update({ action: "set", ids: ["a", "b", "c"], archived: true });
  const mtime = fs.statSync(path).mtimeMs;
  // A held lock proves the no-op path never takes it.
  fs.mkdirSync(`${path}.lock`);
  await store.forget(["zzz", "yyy"]);
  fs.rmdirSync(`${path}.lock`);
  assert.equal(fs.statSync(path).mtimeMs, mtime);

  await store.forget(new Set(["a", "c", "zzz"]));
  assert.deepEqual(Object.keys(readFile().sessions), ["b"]);
  assert.equal(readFile().revision, 2);
});

test("read times survive a round trip, are not written while empty, and go with a deleted session", async (t) => {
  const { readFile } = fixture(t);
  await store.update({ action: "set", ids: ["a"], pinned: true });
  assert.equal("readAt" in readFile(), false);

  const before = Date.now();
  await store.update({ action: "read", ids: ["a", "b"] });
  const file = readFile();
  assert.deepEqual(Object.keys(file.readAt).sort(), ["a", "b"]);
  assert.ok(file.readAt.a >= before && file.readAt.a <= Date.now(), "stamped with the server's clock");
  assert.deepEqual((await store.read()).readAt, file.readAt);

  // Deleting a session with only a read time still forgets it.
  await store.forget(["b"]);
  assert.deepEqual(Object.keys(readFile().readAt), ["a"]);
  await store.forget(["a"]);
  assert.equal("readAt" in readFile(), false);
  assert.deepEqual(readFile().sessions, {});
});
