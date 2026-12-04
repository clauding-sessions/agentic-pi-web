// The runner's control channel with the real system pi (skipped without it):
// what it refuses, resuming a session, the sandbox the device requires, the
// remote PC's own pause and unpair, and the certificate renewed on its own.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { findLauncher } from "@pi2web/sandbox";
import { skipWithoutPi } from "@pi2web/server/testing";
import type { RemoteRequestError } from "./device-control.ts";
import { frames, remoteRig, waitFor } from "./runner.test-support.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

test("a session starts only in an allowed folder, resumes by id, and refuses what would leave the session", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig();
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  await assert.rejects(control.request("session.start", { cwd: rig.root }, 10_000), (error: RemoteRequestError) => error.code === "not_allowed");
  await assert.rejects(control.request("session.start", { cwd: join(rig.project, "missing") }, 10_000), (error: RemoteRequestError) => error.code === "not_allowed");

  const { sessionId } = await control.request("session.start", { cwd: rig.project, provider: "mock", modelId: "mock-think", thinkingLevel: "high" }, 30_000);
  const stream = rig.connections.session(rig.deviceId, sessionId);
  stream.send({ type: "prompt", id: "o-1", message: "Hello" });
  await waitFor(() => frames(stream.records).some((f) => f.type === "agent_settled"), 15_000, "the run");
  stream.send({ type: "switch_session", id: "o-2", sessionPath: "/etc/passwd" });
  const refused = await waitFor(() => frames(stream.records).find((f) => f.id === "o-2"), 5_000, "the refusal");
  assert.equal(refused.success, false);
  assert.match(String(refused.error), /does not pass switch_session/);
  stream.send({ type: "get_state", id: "o-3" });
  const state = await waitFor(() => frames(stream.records).find((f) => f.id === "o-3"), 5_000, "the state");
  assert.equal((state.data as { model?: { id?: string } }).model?.id, "mock-think");

  assert.deepEqual(await control.request("session.stop", { sessionId }, 10_000), {});
  await waitFor(() => stream.exit, 10_000, "the exit frame");
  await waitFor(() => rig.runner.status().sessions.length === 0, 5_000, "the session to leave the status once acknowledged");
  const again = await control.request("session.start", { cwd: rig.project, sessionId }, 30_000);
  assert.equal(again.sessionId, sessionId);
  const resumed = rig.connections.session(rig.deviceId, sessionId);
  resumed.send({ type: "get_messages", id: "o-4" });
  const messages = await waitFor(() => frames(resumed.records).find((f) => f.id === "o-4"), 10_000, "the resumed transcript");
  assert.ok(JSON.stringify(messages).includes("Hello"), JSON.stringify(messages).slice(0, 300));
});

test("the sandbox is required from the start: without one that can start, the agent's tools do not run", { skip: skipWithoutPi || (findLauncher(process.platform, process.env.PATH) ? "a sandbox can start here" : false) }, async (t) => {
  const reply = (request: unknown) => (JSON.stringify(request).includes('"role":"tool"') ? ["ok"] : { toolCalls: [{ name: "bash", arguments: { command: "echo ran > proof" } }] });
  const rig = await remoteRig({ llm: { reply } });
  t.after(() => rig.close());
  const { sessionId } = await rig.connections.control(rig.deviceId).request("session.start", { cwd: rig.project }, 30_000);
  const stream = rig.connections.session(rig.deviceId, sessionId);
  stream.send({ type: "prompt", id: "o-1", message: "Run it." });
  await waitFor(() => frames(stream.records).some((f) => f.type === "agent_settled"), 15_000, "the run");
  // The tool result the model got: the sandbox's refusal, not the command's output.
  assert.match(JSON.stringify(rig.llm.requests[1]), /"role":"tool","content":"[^"]*(bwrap|sandbox)/i);
  const { existsSync } = await import("node:fs");
  assert.equal(existsSync(join(rig.project, "proof")), false);
});

test("pause keeps the runner away until resume; unpair stops its sessions and forgets the orchestrator", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig();
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  const { sessionId } = await control.request("session.start", { cwd: rig.project }, 30_000);

  rig.runner.pause();
  await waitFor(() => !rig.connections.online(rig.deviceId), 5_000, "the disconnect");
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(rig.connections.online(rig.deviceId), false, "no reconnect while paused");
  assert.equal(rig.runner.localStatus().connection, "paused");
  assert.equal(rig.runner.status().sessions[0]?.state, "idle", "the session keeps running");
  rig.runner.resume();
  await waitFor(() => rig.connections.online(rig.deviceId), 5_000, "the reconnect");

  assert.equal(await rig.runner.unpair(), true);
  await waitFor(() => !rig.connections.online(rig.deviceId), 5_000, "the goodbye");
  assert.equal(rig.runner.identity.pairing, undefined);
  assert.equal(rig.runner.status().sessions.length, 0);
  await waitFor(() => rig.runner.localStatus().connection === "unpaired", 5_000, "the runner to wait for a pairing");
  const events = rig.runner.identity.audit.read(50).map((entry) => entry.event);
  for (const event of ["runner.paused", "runner.resumed", "unpaired"]) assert.ok(events.includes(event), event);
  assert.ok(sessionId);
});

test("a device certificate past two thirds of its life is renewed over the control channel", { skip: skipWithoutPi }, async (t) => {
  // The orchestrator's clock stands 21 days back while it pairs, and is right again before the runner connects:
  // the certificate is due on the first connection, the renewed one is not.
  let offset = 21 * DAY_MS;
  const rig = await remoteRig({ orchestratorNow: () => new Date(Date.now() - offset), onPaired: () => void (offset = 0) });
  t.after(() => rig.close());
  await waitFor(() => rig.runner.identity.audit.read(50).some((entry) => entry.event === "certificate.renewed"), 10_000, "the renewal");
  const device = rig.remote.devices.get(rig.deviceId);
  assert.equal(device?.certificates.length, 2, "the old certificate stays valid until it expires");
  // The next connection uses the new certificate.
  await rig.cut();
  await rig.restore();
  await waitFor(() => rig.connections.online(rig.deviceId), 10_000, "the reconnect with the new certificate");
  assert.equal(rig.runner.identity.certificateDue(), false);
});
