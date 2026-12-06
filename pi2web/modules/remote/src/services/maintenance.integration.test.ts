// Maintenance orders on the control channel (T12.7) with the real system pi:
// the PC's switch, the script kept only with the announced SHA-256 and
// version, the transfer channel bound to its device, and the runner's own
// update refused when nothing would start it again.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MAINTENANCE_OFF, PROTOCOL_VERSION } from "@pi2web/remote-protocol";
import { skipWithoutPi } from "@pi2web/server/testing";
import type { RemoteRequestError } from "./device-control.ts";
import { remoteRig } from "./runner.test-support.ts";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const audit = (dir: string) =>
  readFileSync(join(dir, "audit.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { event: string } & Record<string, unknown>);

/** A stand-in for update-pi.sh: it names its version and leaves a mark in HOME. */
const fakePiScript = (version: string) => Buffer.from(`#!/bin/sh\nPI_VERSION='${version}'\necho "ran with $1"\ntouch "$HOME/ran"\n`);

test("while remote maintenance is off, the runner lists pi's packages and refuses every change", { skip: skipWithoutPi }, async (t) => {
  const rig = await remoteRig();
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  assert.equal(control.minor, PROTOCOL_VERSION.minor);
  const list = await control.request("maintenance.pi", { command: "list" }, 30_000);
  assert.equal(list.exitCode, 0);
  assert.match(list.output, /No packages installed/);
  const refused = (error: RemoteRequestError) => error.code === "not_allowed" && error.message === MAINTENANCE_OFF;
  await assert.rejects(control.request("maintenance.pi", { command: "install", source: "npm:p2w-never-installed" }, 10_000), refused);
  const bytes = fakePiScript("9.9.9");
  const offer = rig.offers.offer(rig.deviceId, bytes);
  await assert.rejects(control.request("maintenance.run", { script: "update-pi", version: "9.9.9", ...offer }, 10_000), refused);
  assert.equal(existsSync(join(rig.root, "ran")), false);
  assert.ok(audit(rig.runnerDir).some((e) => e.event === "maintenance.refused" && e.reason === "off" && e.command === "install"));
});

test("a script runs only when it matches the SHA-256 and the version of the order", async (t) => {
  const rig = await remoteRig({ settings: { maintenance: true } });
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  const bytes = fakePiScript("9.9.9");

  // The orchestrator announces another checksum than the file it sends: nothing is kept or run.
  const wrong = rig.offers.offer(rig.deviceId, bytes);
  await assert.rejects(
    control.request("maintenance.run", { script: "update-pi", version: "9.9.9", ...wrong, sha256: sha(Buffer.from("something else")) }, 10_000),
    (error: RemoteRequestError) => error.code === "invalid_params" && /SHA-256/.test(error.message),
  );
  assert.equal(existsSync(join(rig.root, "ran")), false);

  // The right file for another version.
  const other = rig.offers.offer(rig.deviceId, bytes);
  await assert.rejects(control.request("maintenance.run", { script: "update-pi", version: "9.9.8", ...other }, 10_000), (error: RemoteRequestError) => error.code === "invalid_params" && /version 9.9.8/.test(error.message));
  assert.equal(existsSync(join(rig.root, "ran")), false);

  // An id that was never offered (or was used): the transfer channel refuses it.
  await assert.rejects(control.request("maintenance.run", { script: "update-pi", version: "9.9.9", ...wrong }, 10_000), (error: RemoteRequestError) => error.code === "invalid_params");

  const right = rig.offers.offer(rig.deviceId, bytes);
  const result = await control.request("maintenance.run", { script: "update-pi", version: "9.9.9", ...right }, 10_000);
  assert.deepEqual(result, { exitCode: 0, output: "ran with --from-runner\n", truncated: false, restart: false });
  assert.equal(existsSync(join(rig.root, "ran")), true);
  const events = audit(rig.runnerDir).filter((e) => e.event.startsWith("maintenance."));
  assert.deepEqual(
    events.map((e) => [e.event, e.reason ?? e.exitCode ?? null]),
    [
      ["maintenance.refused", "transfer"],
      ["maintenance.refused", "version"],
      ["maintenance.refused", "transfer"],
      ["maintenance.script", null],
      ["maintenance.script.ended", 0],
    ],
  );
});

test("the runner updates itself only from an installed copy that a service starts again", async (t) => {
  const rig = await remoteRig({ settings: { maintenance: true } });
  t.after(() => rig.close());
  const control = rig.connections.control(rig.deviceId);
  const offer = rig.offers.offer(rig.deviceId, Buffer.from("#!/bin/sh\nVERSION='1.0.0'\n"));
  await assert.rejects(control.request("maintenance.run", { script: "update-runner", version: "1.0.0", ...offer }, 10_000), (error: RemoteRequestError) => error.code === "not_allowed" && /install-runner.sh/.test(error.message));
  assert.deepEqual(rig.runner.status(4).install, { installed: false, service: false, failedUpdate: null });
});
