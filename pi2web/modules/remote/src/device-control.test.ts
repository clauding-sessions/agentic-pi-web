// The orchestrator's requests to a device: they wait while it is away, unless
// given up; nothing waits once the orchestrator stops.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DeviceControl, type RemoteRequestError } from "./device-control.ts";
import { RemoteConnections } from "./connections.ts";

test("a request waits while the device is away, and its signal gives it up", async () => {
  const control = new DeviceControl();
  const ended = new AbortController();
  const waiting = control.request("status.get", {}, 0, ended.signal);
  ended.abort();
  await assert.rejects(waiting, (error: RemoteRequestError) => error.code === "closed");
  await assert.rejects(control.request("status.get", {}, 0, ended.signal), (error: RemoteRequestError) => error.code === "closed");
});

test("stopping the connections fails every waiting request and leaves no timer behind", async () => {
  const connections = new RemoteConnections("0.0.0-test");
  const waiting = connections.control("device-1").request("status.get", {}, 60_000);
  connections.close();
  await assert.rejects(waiting, (error: RemoteRequestError) => error.code === "closed");
});
