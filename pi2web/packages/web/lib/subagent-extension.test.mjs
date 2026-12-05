import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { toolCardSession } = await jiti.import("./subagent-extension.ts");

test("a tool card opens the session of a subagent or of a remote task, labelled by its description", () => {
  assert.deepEqual(toolCardSession({ kind: "pi-web-subagent", sessionId: "s1", profile: "explore", description: "" }), { sessionId: "s1", label: "explore" });
  assert.deepEqual(toolCardSession({ kind: "pi2web-remote-task", sessionId: "remote.d-aaaaaaaaaaaa.s2", pc: "Build box", description: "Run the tests", status: "completed" }), { sessionId: "remote.d-aaaaaaaaaaaa.s2", label: "Run the tests" });
  assert.deepEqual(toolCardSession({ kind: "pi2web-remote-task", sessionId: "remote.d-aaaaaaaaaaaa.s2", pc: "Build box", description: "" }), { sessionId: "remote.d-aaaaaaaaaaaa.s2", label: "Build box" });
  for (const other of [undefined, null, "x", { kind: "pi-web-subagent" }, { kind: "other", sessionId: "s" }]) assert.equal(toolCardSession(other), null);
});
