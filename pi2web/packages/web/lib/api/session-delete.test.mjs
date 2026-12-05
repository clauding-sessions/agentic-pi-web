import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// A project's "Delete all sessions": POST /api/sessions/delete in parts.
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { deleteProjectSessions, PROJECT_DELETE_IDS_PER_REQUEST } = await jiti.import("./sessions.ts");

/** Runs `call` with `route` answering the page's fetch. */
async function withRoute(route, call) {
  const original = globalThis.fetch;
  globalThis.fetch = route;
  try {
    return await call();
  } finally {
    globalThis.fetch = original;
  }
}

function deleteFetch(respond) {
  const calls = [];
  const route = async (url, init) => {
    const { ids } = JSON.parse(init.body);
    calls.push({ url, method: init.method, contentType: init.headers["Content-Type"], ids });
    const answer = await respond(ids, calls.length);
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  };
  return { calls, route };
}

test("a project's delete-all goes out in parts, one at a time, and sums what each deleted", async () => {
  const ids = Array.from({ length: PROJECT_DELETE_IDS_PER_REQUEST * 2 + 3 }, (_, index) => `s${index}`);
  const { calls, route } = deleteFetch((part, call) => ({
    body: {
      // The server answers subagent sessions too, and keeps one that started running.
      deleted: [...part.filter((id) => id !== "s7"), ...(call === 1 ? ["s0-child"] : [])],
      missing: [],
      running: part.includes("s7") ? ["s7"] : [],
    },
  }));

  const outcome = await withRoute(route, () => deleteProjectSessions(ids));

  assert.deepEqual(calls.map((call) => call.ids.length), [PROJECT_DELETE_IDS_PER_REQUEST, PROJECT_DELETE_IDS_PER_REQUEST, 3]);
  assert.deepEqual(calls.flatMap((call) => call.ids), ids);
  for (const call of calls) assert.deepEqual([call.url, call.method, call.contentType], ["/api/sessions/delete", "POST", "application/json"]);
  assert.deepEqual(outcome.deletedRoots, ids.filter((id) => id !== "s7"));
  assert.ok(outcome.deleted.includes("s0-child"));
  assert.equal(outcome.deleted.length, ids.length);
  assert.deepEqual(outcome.running, ["s7"]);
  assert.equal(outcome.error, null);
});

test("a refused or failed part ends a project's delete-all, reporting what went before it", async () => {
  const ids = Array.from({ length: PROJECT_DELETE_IDS_PER_REQUEST + 1 }, (_, index) => `s${index}`);
  const refused = deleteFetch((part, call) => (call === 1
    ? { body: { deleted: part, missing: [], running: [] } }
    : { status: 403, body: { error: "Untrusted API request" } }));
  const outcome = await withRoute(refused.route, () => deleteProjectSessions(ids));
  assert.equal(refused.calls.length, 2);
  assert.equal(outcome.deletedRoots.length, PROJECT_DELETE_IDS_PER_REQUEST);
  assert.equal(outcome.error, "Untrusted API request");

  // No JSON error: the status stands in; a network failure ends it too.
  const bare = await withRoute(async () => new Response("oops", { status: 502 }), () => deleteProjectSessions(["a"]));
  assert.deepEqual(bare, { deletedRoots: [], deleted: [], running: [], error: "HTTP 502" });
  const offline = await withRoute(async () => { throw new TypeError("Failed to fetch"); }, () => deleteProjectSessions(["a", "b"]));
  assert.deepEqual(offline, { deletedRoots: [], deleted: [], running: [], error: "Failed to fetch" });
  assert.deepEqual(await withRoute(async () => { throw new Error("never called"); }, () => deleteProjectSessions([])), { deletedRoots: [], deleted: [], running: [], error: null });
});
