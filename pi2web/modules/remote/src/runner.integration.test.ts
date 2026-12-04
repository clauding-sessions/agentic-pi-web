// T12.3 acceptance (skipped without pi): the connection drops in the middle of
// a run; the run ends on the remote PC anyway, and after the reconnect the
// orchestrator has every event and the result, each once and in order. Also:
// a command sent while the PC is away arrives once, after the reconnect; an
// asked tool call waits across a disconnect until the orchestrator answers.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { skipWithoutPi } from "@pi2web/server/testing";
import { frames, remoteRig, waitFor } from "./runner.test-support.ts";

const PIECES = Array.from({ length: 12 }, (_, i) => `part${i + 1} `);

test("a run goes on while the connection is down; after the reconnect the orchestrator has every event and the result", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig({ llm: { reply: () => PIECES, delayMs: 120 } });
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  const { sessionId } = await control.request("session.start", { cwd: rig.project }, 30_000);
  const stream = rig.connections.session(rig.deviceId, sessionId);
  await waitFor(() => stream.connected, 10_000, "the session channel");

  stream.send({ type: "prompt", id: "o-1", message: "Write the parts." });
  await waitFor(() => frames(stream.records).some((f) => f.type === "message_update"), 10_000, "the run to stream");
  await rig.cut();
  await waitFor(() => !rig.connections.online(rig.deviceId) && !stream.connected, 5_000, "the cut");
  const before = frames(stream.records).length;

  // Sent while the PC is away: it reaches pi once, after the reconnect.
  stream.send({ type: "get_state", id: "o-2" });
  // The run ends on the remote PC without the orchestrator.
  await waitFor(() => rig.runner.status().sessions.find((s) => s.sessionId === sessionId)?.state === "idle", 15_000, "the run to end on the runner");
  assert.ok(!frames(stream.records).some((f) => f.type === "agent_settled"), "the end has not reached the orchestrator yet");
  assert.equal(rig.llm.requests.length, 1);

  await rig.restore();
  await waitFor(() => frames(stream.records).some((f) => f.type === "agent_settled") && frames(stream.records).some((f) => f.id === "o-2"), 20_000, "the report after the reconnect");
  const all = frames(stream.records);
  assert.ok(all.length > before, "events from the disconnected time arrived");

  // Every frame once, in order.
  const seqs = stream.records.map((record) => ("seq" in record ? record.seq : 0));
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1));
  assert.equal(all.filter((f) => f.type === "response" && f.id === "o-1").length, 1);
  assert.equal(all.filter((f) => f.type === "response" && f.id === "o-2").length, 1);
  assert.equal(all.filter((f) => f.type === "agent_start").length, 1);
  assert.equal(all.filter((f) => f.type === "agent_settled").length, 1);

  // The result: the whole answer, also when asked for afterwards.
  const end = all.filter((f) => f.type === "message_end").map((f) => JSON.stringify(f.message)).find((m) => m.includes('"assistant"'));
  assert.ok(end?.includes(PIECES.join("").trim()), "the final message holds every part");
  stream.send({ type: "get_last_assistant_text", id: "o-3" });
  const answer = await waitFor(() => frames(stream.records).find((f) => f.id === "o-3"), 10_000, "the last answer");
  assert.equal((answer.data as { text?: string }).text?.trim(), PIECES.join("").trim());
  await waitFor(() => control.status?.sessions.find((s) => s.sessionId === sessionId)?.state === "idle", 5_000, "the runner's status");

  const audit = rig.runner.identity.audit.read(100).map((entry) => entry.event);
  for (const event of ["session.started", "session.command", "connection.closed", "connection.opened"]) assert.ok(audit.includes(event), event);
});

test("an asked tool call waits across a disconnect, and runs once the orchestrator answers", { skip: skipWithoutPi }, async (t) => {
  const reply = (request: unknown) =>
    JSON.stringify(request).includes('"role":"tool"') ? ["Removed."] : { toolCalls: [{ name: "bash", arguments: { command: "rm -rf build" } }] };
  // The sandbox is off here (no bubblewrap in every test machine); the approval is what waits.
  const rig = await remoteRig({ llm: { reply, delayMs: 300 }, settings: { sandbox: false } });
  t.after(() => rig.close());
  mkdirSync(join(rig.project, "build"));
  const { sessionId } = await rig.connections.control(rig.deviceId).request("session.start", { cwd: rig.project }, 30_000);
  const stream = rig.connections.session(rig.deviceId, sessionId);
  await waitFor(() => stream.connected, 10_000, "the session channel");

  stream.send({ type: "prompt", id: "o-1", message: "Clean up." });
  await waitFor(() => frames(stream.records).some((f) => f.type === "agent_start"), 10_000, "the run");
  await rig.cut();
  // The question comes while the PC is away: it waits, with no deadline of the runner's.
  await waitFor(() => rig.runner.status().sessions[0]?.state === "awaiting_input", 15_000, "the approval dialog");
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  assert.equal(rig.runner.status().sessions[0]?.state, "awaiting_input");
  assert.ok(existsSync(join(rig.project, "build")), "nothing ran before the answer");

  await rig.restore();
  const dialog = await waitFor(() => frames(stream.records).find((f) => f.type === "extension_ui_request" && f.method === "select"), 20_000, "the dialog on the orchestrator");
  assert.match(String(dialog.title), /^Allow bash\?\n\nrm -rf build/);
  const [allow] = dialog.options as string[];
  stream.send({ type: "extension_ui_response", id: dialog.id, value: allow });
  await waitFor(() => frames(stream.records).some((f) => f.type === "agent_settled"), 20_000, "the run's end");
  assert.equal(existsSync(join(rig.project, "build")), false);
  const audit = rig.runner.identity.audit.read(100);
  assert.ok(audit.some((entry) => entry.event === "tool.check" && entry.tool === "bash" && entry.action === "ask"));
  assert.ok(!JSON.stringify(audit).includes("rm -rf"), "the audit names the tool, not the command");
});
