// T12.4/6 (skipped without pi): fork, clone and navigate_tree of a remote
// session run on its PC, by the session's own pi there (protocol 1.5). The
// copy is a new session of the same PC, in the same folder; moving the leaf
// runs the bridge's command with a token, as on the orchestrator.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BRIDGE_COMMAND } from "@pi2web/bridge";
import { parseSessionLines } from "@pi2web/session-files";
import { parseRemoteSessionId, remoteSessionId } from "@pi2web/shared/remote-ids";
import { skipWithoutPi } from "@pi2web/server/testing";
import { frames, remoteRig, waitFor } from "./runner.test-support.ts";
import { RemoteSessionMethods } from "./session-methods.ts";

test("a remote session is cloned and forked on its PC, and its leaf moves there", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig({ llm: { reply: () => ["Done."] } });
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  const { sessionId } = await control.request("session.start", { cwd: rig.project }, 30_000);
  const stream = rig.connections.session(rig.deviceId, sessionId);
  await waitFor(() => stream.connected, 10_000, "the session channel");
  for (const [i, message] of ["First task", "Second task"].entries()) {
    stream.send({ type: "prompt", id: `p-${i}`, message });
    await waitFor(() => frames(stream.records).filter((f) => f.type === "agent_settled").length > i, 15_000, "the run");
  }
  const methods = new RemoteSessionMethods(rig.connections, () => "Build box");
  const id = remoteSessionId(rig.deviceId, sessionId) ?? assert.fail("a remote id");

  const read = async (pcId: string) => {
    const chunk = await control.request("session.read", { sessionId: pcId, offset: 0 }, 10_000);
    return parseSessionLines(Buffer.from(chunk.data, "base64").toString("utf8"));
  };
  const entries = await read(sessionId);
  const users = entries.filter((e) => e.type === "message" && (e.message as { role?: string }).role === "user");
  const second = users[1]?.id as string;

  const clone = await methods.copy(id, { position: "at", entryId: null });
  const cloneId = parseRemoteSessionId(clone.sessionId)?.sessionId ?? assert.fail("a copy of the same PC");
  assert.notEqual(cloneId, sessionId);
  assert.equal((await read(cloneId)).filter((e) => e.type === "message").length, entries.filter((e) => e.type === "message").length);

  const fork = await methods.copy(id, { position: "before", entryId: second });
  assert.equal(fork.text, "Second task");
  const forkId = parseRemoteSessionId(fork.sessionId)?.sessionId ?? assert.fail("a copy of the same PC");
  assert.ok(!JSON.stringify(await read(forkId)).includes("Second task"), "the fork ends before the message");
  const listed = (await control.request("sessions.list", {}, 10_000)).sessions.map((s) => s.sessionId);
  for (const copy of [cloneId, forkId]) assert.ok(listed.includes(copy), copy);

  // navigate_tree: back to before the second message, through the bridge's command on the PC.
  const actions = methods.actions(id);
  const target = users[0]?.id as string;
  const token = await actions.prepare({ action: "navigate_tree", targetId: target });
  stream.send({ type: "prompt", id: "nav", message: `/${BRIDGE_COMMAND} ${token}` });
  await waitFor(() => frames(stream.records).some((f) => f.type === "response" && f.id === "nav"), 15_000, "the command's answer");
  assert.deepEqual(await actions.outcome(token), { status: "done", result: { cancelled: false } });
  await assert.rejects(methods.copy(id, { position: "before", entryId: "zzzzzzzz" }), /Only a message of yours/);
  const audit = rig.runner.identity.audit.read(100).map((entry) => entry.event);
  assert.ok(audit.includes("session.copy"));
});
