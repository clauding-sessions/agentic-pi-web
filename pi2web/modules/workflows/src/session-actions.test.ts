import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkflowError } from "@pi2web/workflows";
import { sessionActions, type SessionHandover } from "./session-actions.ts";

const nothing: SessionHandover = {
  sessionsDir: "/unused",
  isServerSession: () => false,
  stats: async () => undefined,
  markdown: async () => undefined,
  exportHtml: async () => undefined,
  rename: async () => false,
  setUiState: async () => false,
  deleteSessions: async () => 0,
};

test("a session that does not exist is the engine's not_found, for every operation", async () => {
  const actions = sessionActions(nothing);
  for (const call of [
    () => actions.stats("s"),
    () => actions.markdown("s", { full: false }),
    () => actions.exportHtml("s"),
    () => actions.rename("s", "name"),
    () => actions.setUiState("s", { pinned: true }),
  ]) {
    await assert.rejects(call, (error: unknown) => error instanceof WorkflowError && error.code === "not_found");
  }
});

test("an existing session answers each operation with the handover's value", async () => {
  const actions = sessionActions({
    ...nothing,
    stats: async () => ({ totalMessages: 3 }),
    markdown: async () => ({ markdown: "## User", messageCount: 1, omittedMessages: 0 }),
    exportHtml: async () => ({ html: "<p>", fileName: "s.html" }),
    rename: async () => true,
    setUiState: async () => true,
  });
  assert.deepEqual(await actions.stats("s"), { totalMessages: 3 });
  assert.equal((await actions.markdown("s", { full: true })).messageCount, 1);
  assert.equal((await actions.exportHtml("s")).fileName, "s.html");
  await actions.rename("s", "name");
  await actions.setUiState("s", { archived: true });
});

test("a refusal the sessions module words for the user reaches the node; any other failure stays internal", async () => {
  const { HTTPException } = await import("hono/http-exception");
  const refusing = sessionActions({
    ...nothing,
    rename: async () => {
      throw new HTTPException(409, { message: "The session's folder no longer exists, so pi cannot open it to rename it" });
    },
    deleteSessions: async () => {
      throw new Error("disk on fire");
    },
  });
  await assert.rejects(refusing.rename("s", "x"), (error: unknown) => error instanceof WorkflowError && error.code === "session_failed" && /folder no longer exists/.test(error.message));
  const { relayedDelete } = await import("./session-actions.ts");
  await assert.rejects(relayedDelete({ ...nothing, deleteSessions: async () => { throw new Error("disk on fire"); } })(["s"]), /disk on fire/);
});
