// T12.7/7: an update waits for the sessions that work (no new one starts meanwhile), ends the
// idle ones, then runs; sessions that keep working past the wait make it fail with `busy`.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { RunnerIdentity } from "@pi2web/remote-tls";
import { RequestError } from "./control-error.ts";
import { Maintenance, type MaintenanceHost } from "./maintenance.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";

const dir = mkdtempSync(join(tmpdir(), "p2w-maintenance-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const script = Buffer.from("#!/bin/sh\nPI_VERSION='9.9.9'\necho updated\n");
const order = { script: "update-pi" as const, version: "9.9.9", size: script.length, sha256: createHash("sha256").update(script).digest("hex"), transferId: "t1" };

function setup(working: () => number, waitMs: number) {
  const events: string[] = [];
  const host: MaintenanceHost = {
    dir,
    settings: () => ({ ...DEFAULT_SETTINGS, maintenance: true }),
    piPath: () => undefined,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    audit: new RunnerIdentity(dir).audit,
    receive: async () => {
      events.push("received");
      return script;
    },
    workingSessions: working,
    stopIdleSessions: async () => {
      events.push("idle stopped");
    },
    installation: () => undefined,
    service: false,
    refreshPi: async () => {
      events.push("pi refreshed");
    },
  };
  return { events, maintenance: new Maintenance(host, { waitMs }) };
}

test("an update waits for running sessions, holds new ones back, ends the idle ones, then runs", async () => {
  let working = 1;
  const { events, maintenance } = setup(() => working, 20_000);
  const run = maintenance.run(order);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(events, ["received"]);
  assert.equal(maintenance.updating, true, "no session starts while the update waits");
  working = 0;
  const result = await run;
  assert.equal(result.exitCode, 0);
  assert.match(result.output, /updated/);
  assert.deepEqual(events, ["received", "idle stopped", "pi refreshed"]);
  assert.equal(maintenance.updating, false);
});

test("sessions that work past the wait make the update fail with busy; nothing ran", async () => {
  const { events, maintenance } = setup(() => 1, 300);
  await assert.rejects(maintenance.run(order), (error: unknown) => error instanceof RequestError && error.code === "busy" && /still run/.test(error.message));
  assert.deepEqual(events, ["received"]);
  assert.equal(maintenance.updating, false);
});
