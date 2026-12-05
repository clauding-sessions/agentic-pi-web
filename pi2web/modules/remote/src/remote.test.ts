// Settings › Remote over HTTP: off from the start with no keys made, only LAN
// or WireGuard addresses, ports apart from the web UI's; then a pairing
// through the routes, the runner's control channel, and a revocation.
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FrameDecoder, LIMITS, PROTOCOL_VERSION, encodeFrame } from "@pi2web/remote-protocol";
import { RunnerIdentity, pairRunner } from "@pi2web/remote-tls";
import { fakePiTestApp } from "@pi2web/server/testing";
import { createRemoteModule } from "./index.ts";

function setup(t: { after(fn: () => unknown): void }) {
  const root = mkdtempSync(join(tmpdir(), "p2w-remote-module-"));
  const module = createRemoteModule();
  const app = fakePiTestApp([module], { P2W_STATE_DIR: join(root, "state"), P2W_PUBLIC_PORT: "off", P2W_PORT: "31415" });
  t.after(async () => {
    await module.close?.();
    await app.processes.closeAll();
    rmSync(root, { recursive: true, force: true });
  });
  return { ...app, root, state: join(root, "state") };
}

const json = async (response: Response | Promise<Response>) => (await response).json() as Promise<any>;
const on = { enabled: true, host: "127.0.0.1", port: 0, pairingPort: 0 };

test("orchestrator mode is off from the start, and nothing is created until it is turned on", async (t) => {
  const { call, state } = setup(t);
  const view = await json(call("/api/remote"));
  assert.equal(view.settings.enabled, false);
  assert.equal(view.listening, null);
  assert.deepEqual(view.devices, []);
  assert.equal(existsSync(join(state, "remote", "ca.key")), false);
  const invite = await call("/api/remote/invitations", {});
  assert.equal(invite.status, 409);
  assert.match(((await invite.json()) as any).error ?? "", /orchestrator mode/);
});

test("the listener binds only to a LAN or WireGuard address, on a port of its own", async (t) => {
  const { call } = setup(t);
  for (const [settings, message] of [
    [{ ...on, host: "0.0.0.0" }, /not to every interface/],
    [{ ...on, host: "203.0.113.5" }, /not a LAN or WireGuard address/],
    [{ ...on, host: "pi.example.com" }, /IP address/],
    [{ ...on, host: "" }, /Choose the LAN or WireGuard address/],
    [{ ...on, port: 31415 }, /used by the web UI/],
    [{ ...on, port: 40000, pairingPort: 40000 }, /must differ/],
  ] as const) {
    const response = await call("/api/remote/settings", settings, "PUT");
    assert.equal(response.status, 400, JSON.stringify(settings));
    assert.match(((await response.json()) as any).error, message);
  }
  assert.equal((await call("/api/remote/settings", { ...on, extra: 1 }, "PUT")).status, 400);
});

test("pairing through the routes, the control channel, and revocation", async (t) => {
  const { call, root, state } = setup(t);
  const view = await json(call("/api/remote/settings", on, "PUT"));
  assert.equal(view.listening.host, "127.0.0.1");
  assert.equal(view.pairing, false);

  const created = await json(call("/api/remote/invitations", { minutes: 5 }));
  assert.match(created.invitation, /^p2w-invite:/);
  const runner = new RunnerIdentity(join(root, "runner"));
  let shown = "";
  const paired = pairRunner(runner, { invitation: created.invitation, name: "Build box", software: "0.1.0", onVerification: (code) => (shown = code) });

  let pending: any;
  for (let i = 0; i < 200 && !pending; i++) {
    pending = (await json(call("/api/remote"))).invitations.find((entry: any) => entry.id === created.id)?.pending;
    if (!pending) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(pending.name, "Build box");
  const confirmed = await json(call(`/api/remote/invitations/${created.id}/confirm`, {}));
  const pairing = await paired;
  assert.equal(pairing.deviceId, confirmed.deviceId);
  assert.equal(shown, pending.verification);

  // The control channel: the orchestrator's hello first, then the runner's, then the welcome.
  const { socket } = await runner.connect();
  const decoder = new FrameDecoder(LIMITS.controlFrameBytes);
  const frames: any[] = [];
  socket.on("data", (chunk: Buffer) => frames.push(...decoder.push(chunk).map((text) => JSON.parse(text))));
  const until = async (count: number) => {
    for (let i = 0; i < 300 && frames.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  await until(1);
  assert.equal(frames[0].role, "orchestrator");
  socket.write(encodeFrame({ type: "hello", role: "runner", protocol: PROTOCOL_VERSION, software: "0.1.0", pi: null, channel: { kind: "control" } }, LIMITS.handshakeFrameBytes));
  await until(2);
  assert.deepEqual(frames[1], { type: "welcome", kind: "control", minor: PROTOCOL_VERSION.minor });
  socket.write(encodeFrame({ type: "ping", nonce: "n1" }, LIMITS.controlFrameBytes));
  await until(3);
  assert.deepEqual(frames[2], { type: "pong", nonce: "n1" });

  const listed = await json(call("/api/remote"));
  assert.deepEqual(listed.devices.map((device: any) => [device.name, device.state, device.online]), [["Build box", "active", true]]);

  const closed = new Promise((resolve) => socket.once("close", resolve));
  assert.equal((await call(`/api/remote/devices/${confirmed.deviceId}/revoke`, {})).status, 200);
  await closed;
  assert.equal((await json(call("/api/remote"))).devices[0].state, "revoked");
  await assert.rejects(async () => {
    const again = await runner.connect();
    await new Promise((resolve, reject) => {
      again.socket.once("data", resolve);
      again.socket.once("close", () => reject(new Error("closed")));
    });
  }, /closed/);

  const events = (await json(call("/api/remote/audit?limit=50"))).entries.map((entry: any) => entry.event);
  for (const event of ["settings.changed", "listener.started", "invitation.created", "pairing.claimed", "pairing.confirmed", "device.revoked", "connection.refused"]) {
    assert.ok(events.includes(event), event);
  }
  assert.equal(existsSync(join(state, "remote", "ca.key")), true);
});

test("a file path the routes refuse (an encoded slash) answers 403, not an internal error, before the local routes", async (t) => {
  const { call } = setup(t);
  const response = await call("/api/files/tmp%2f..%2fetc?type=list");
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Access denied" });
  assert.equal((await call("/api/files/tmp%2fx?type=mkdir", {})).status, 403);
});

test("the remote folder check refuses a body that is not JSON, as the local route does", async (t) => {
  const { raw } = setup(t);
  const response = await raw("/api/cwd/validate", {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: JSON.stringify({ cwd: "/@remote/abc/home" }),
  });
  assert.equal(response.status, 415);
});
