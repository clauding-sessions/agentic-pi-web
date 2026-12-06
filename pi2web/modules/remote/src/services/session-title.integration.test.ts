// T12.8/1 (skipped without pi): a remote session's automatic title is asked
// inside the session's own pi on the PC, with its model; the orchestrator sends
// only the first message and gets the title back (protocol 1.5).
import assert from "node:assert/strict";
import { test } from "node:test";
import { skipWithoutPi } from "@pi2web/server/testing";
import { remoteRig, waitFor } from "./runner.test-support.ts";

test("the runner names a running session with the session's own model", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig({ llm: { reply: () => ["Fix the failing build"] } });
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  const { sessionId } = await control.request("session.start", { cwd: rig.project }, 30_000);
  await waitFor(() => rig.connections.session(rig.deviceId, sessionId).connected, 10_000, "the session channel");

  const answer = await control.request("session.title", { sessionId, message: "The build fails since yesterday, please fix it." }, 30_000);
  assert.deepEqual(answer, { title: "Fix the failing build" });
  assert.equal(rig.llm.requests.length, 1);
  const request = JSON.stringify(rig.llm.requests[0]);
  assert.ok(request.includes("The build fails since yesterday"), "the message reached the session's model");

  await assert.rejects(control.request("session.title", { sessionId: "00000000-0000-4000-8000-000000000000", message: "x" }, 10_000), /No such session/);
});
