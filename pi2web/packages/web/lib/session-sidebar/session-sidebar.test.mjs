import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { listedUnreadMarks } = await jiti.import("./running.ts");
const { activeMenuRowKey } = await jiti.import("./menu.ts");
const { runSessionAction } = await jiti.import("./row-actions.ts");

test("a loaded list keeps the unread markers of its listed main sessions only", () => {
  const sessions = [
    { id: "main" },
    { id: "child", relation: { kind: "subagent", parentSessionId: "main" } },
    { id: "side", relation: { kind: "side", parentSessionId: "main" } },
  ];
  // Deleted sessions and hidden family members lose theirs.
  assert.deepEqual([...listedUnreadMarks(new Map([["main", 1], ["gone", 2], ["child", 3], ["side", 4]]), sessions)], [["main", 1]]);
  // Nothing goes: the same Map, so nothing re-renders.
  const kept = new Map([["main", 1]]);
  assert.equal(listedUnreadMarks(kept, sessions), kept);
  const none = new Map();
  assert.equal(listedUnreadMarks(none, []), none);
});

test("the open menu marks its row: a session's, a group's header or an archived project's header", () => {
  const project = { key: "/work/alpha" };
  assert.equal(activeMenuRowKey(null), null);
  assert.equal(activeMenuRowKey({ kind: "row", row: { key: "session:a" } }), "session:a");
  assert.equal(activeMenuRowKey({ kind: "group", project }), "group:/work/alpha");
  assert.equal(activeMenuRowKey({ kind: "archive-group", project }), "archive:/work/alpha");
  assert.equal(activeMenuRowKey({ kind: "archive" }), null);
  assert.equal(activeMenuRowKey({ kind: "upload" }), null);
});

test("a session row's menu entries each reach their action with the row's family", () => {
  const family = { root: { id: "main" }, subagents: [] };
  const row = { family };
  const calls = [];
  const handlers = {
    insertIntoChat: (session) => calls.push(["insert", session.id]),
    setPinned: (_family, pinned) => calls.push(["pinned", pinned]),
    startRename: () => calls.push(["rename"]),
    fork: async (forked) => { calls.push(["fork", forked === row]); },
    markRead: (_family, read) => calls.push(["read", read]),
    archive: () => calls.push(["archive"]),
    restore: () => calls.push(["restore"]),
    requestDelete: (_family, shiftKey) => calls.push(["delete", shiftKey]),
  };
  for (const id of ["insert-into-chat", "pin", "unpin", "rename", "fork", "mark-read", "mark-unread", "archive", "unarchive"]) {
    runSessionAction(id, row, false, handlers);
  }
  runSessionAction("delete", row, true, handlers);
  assert.deepEqual(calls, [
    ["insert", "main"],
    ["pinned", true],
    ["pinned", false],
    ["rename"],
    ["fork", true],
    ["read", true],
    ["read", false],
    ["archive"],
    ["restore"],
    ["delete", true],
  ]);
  // Without a composer there is nothing to insert into.
  runSessionAction("insert-into-chat", row, false, { ...handlers, insertIntoChat: undefined });
  assert.equal(calls.length, 10);
});
