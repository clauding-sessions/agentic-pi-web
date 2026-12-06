// T12.4/13 (skipped without pi): the sidebar's search reaches the paired PCs'
// sessions. The PC searches its own files (only the allowed folders), and the
// hit comes back in the remote namespace with its session's row.
import assert from "node:assert/strict";
import { test } from "node:test";
import { remotePath, remoteSessionId } from "@pi2web/shared/remote-ids";
import { skipWithoutPi } from "@pi2web/server/testing";
import { RemoteReads } from "./remote-reads.ts";
import { frames, remoteRig, waitFor } from "./runner.test-support.ts";

test("a search finds a remote PC's session by its messages", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig({ llm: { reply: () => ["The pelican migrates south."] } });
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  const { sessionId } = await control.request("session.start", { cwd: rig.project }, 30_000);
  const stream = rig.connections.session(rig.deviceId, sessionId);
  await waitFor(() => stream.connected, 10_000, "the session channel");
  stream.send({ type: "prompt", id: "p", message: "Tell me about birds" });
  await waitFor(() => frames(stream.records).some((f) => f.type === "agent_settled"), 15_000, "the run");

  const reads = new RemoteReads(rig.connections, () => [{ id: rig.deviceId, name: "Build box" }]);
  const found = await reads.search("pelican");
  assert.equal(found.truncated, false);
  assert.equal(found.results.length, 1);
  const [hit] = found.results;
  assert.equal(hit?.session.id, remoteSessionId(rig.deviceId, sessionId));
  assert.equal(hit?.session.cwd, remotePath(rig.deviceId, rig.project));
  assert.equal(hit?.match.toLowerCase(), "pelican");
  assert.deepEqual((await reads.search("no such words anywhere")).results, []);
});
