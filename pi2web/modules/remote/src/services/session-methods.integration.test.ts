// T12.4/5 (skipped without pi): a remote session's tools and sandbox, asked and
// changed from the orchestrator through the session's pi on the PC (protocol
// 1.5). The PC's rules win: a sandbox it requires stays on, the change lands
// in its audit log, and the session's own folders stay out of the answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { remoteSessionId } from "@pi2web/shared/remote-ids";
import { skipWithoutPi } from "@pi2web/server/testing";
import { remoteRig, waitFor } from "./runner.test-support.ts";
import { RemoteSessionMethods } from "./session-methods.ts";

test("tools and sandbox of a remote session go through its pi; a sandbox the PC requires stays on", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig({ settings: { sandbox: false } });
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  const started = await control.request("session.start", { cwd: rig.project }, 30_000);
  await waitFor(() => rig.connections.session(rig.deviceId, started.sessionId).connected, 10_000, "the session channel");
  const methods = new RemoteSessionMethods(rig.connections, () => "Build box");
  const id = remoteSessionId(rig.deviceId, started.sessionId) ?? assert.fail("a remote id");

  const tools = await methods.tools(id);
  assert.ok(tools.some((tool) => tool.name === "bash" && tool.active), JSON.stringify(tools.map((tool) => tool.name)));
  await methods.setTools(id, ["read"]);
  assert.deepEqual((await methods.tools(id)).filter((tool) => tool.active).map((tool) => tool.name), ["read"]);
  await assert.rejects(methods.setTools(id, ["no_such_tool"]), (error: Error) => /built-in tools/.test(error.message));
  await methods.setTools(id, undefined);
  assert.ok((await methods.tools(id)).find((tool) => tool.name === "bash")?.active);

  // The device's sandbox is off here: the session may turn it on and off.
  assert.equal((await methods.sandbox(id)).enabled, false);
  const on = await methods.setSandbox(id, { enabled: true, network: false });
  assert.equal(on.enabled, true);
  assert.equal(on.network, false);
  assert.ok(!("folders" in on));
  assert.equal((await methods.setSandbox(id, { enabled: false, network: true })).enabled, false);

  const audit = rig.runner.identity.audit.read(100).map((entry) => entry.event);
  for (const event of ["session.tools", "session.sandbox"]) assert.ok(audit.includes(event), event);
  await assert.rejects(methods.tools(remoteSessionId(rig.deviceId, "00000000-0000-4000-8000-000000000000") ?? ""), /No such session/);
});

test("a remote PC that requires the sandbox refuses to turn it off for a session", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig({ settings: { sandbox: true } });
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  const started = await control.request("session.start", { cwd: rig.project }, 30_000);
  await waitFor(() => rig.connections.session(rig.deviceId, started.sessionId).connected, 10_000, "the session channel");
  const methods = new RemoteSessionMethods(rig.connections, () => "Build box");
  const id = remoteSessionId(rig.deviceId, started.sessionId) ?? assert.fail("a remote id");
  assert.equal((await methods.sandbox(id)).enabled, true);
  await assert.rejects(methods.setSandbox(id, { enabled: false, network: true }), (error: Error & { status?: number }) => error.status === 409);
  assert.equal((await methods.sandbox(id)).enabled, true);
});
