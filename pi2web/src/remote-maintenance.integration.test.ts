/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Acceptance of T12.7: a runner installed with install-runner.sh (an older
// version, paired through the script) runs as a "service" (this test starts it
// again when it exits, as systemd would). On the orchestrator's order it
// updates itself to the orchestrator's runner, starts the new version on trial
// and reports it; the update refuses to run while remote maintenance is off.
// The scripts come from Settings › Remote with their SHA-256.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRemoteModule, remoteModule } from "@pi2web/module-remote";
import { buildRunnerArchive, runnerScript } from "@pi2web/runner/maintenance";
import { realPiTestApp, skipWithoutPi } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";
import { json, until } from "./remote.test-support.ts";

const PI_SHA256 = "c".repeat(64);

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Runs the launcher like a service with Restart=on-failure: started again after every exit but 0. */
function supervise(launcher: string, env: NodeJS.ProcessEnv) {
  const state = { child: undefined as ChildProcess | undefined, exits: [] as (number | null)[], output: "", stopped: false };
  const start = () => {
    const child = spawn(launcher, ["start"], { env, stdio: ["ignore", "pipe", "pipe"] });
    state.child = child;
    child.stdout?.on("data", (chunk: Buffer) => (state.output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (state.output += chunk.toString()));
    child.on("exit", (code) => {
      state.exits.push(code);
      if (!state.stopped && code !== 0) setTimeout(start, 200);
    });
  };
  start();
  return {
    state,
    async stop() {
      state.stopped = true;
      const child = state.child;
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await gone;
    },
  };
}

test("a runner installed by script updates itself on the orchestrator's order and reports the new version", { skip: skipWithoutPi, timeout: 240_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "p2w-maint-"));
  const home = join(root, "home");
  mkdirSync(join(home, "agent"), { recursive: true });
  const pc = join(root, "pc");
  const project = join(pc, "project");
  mkdirSync(project, { recursive: true });
  const remote = createRemoteModule({ piDigest: async () => PI_SHA256 });
  const { call, raw } = realPiTestApp(t, [remote, ...MODULES.filter((m) => m !== remoteModule)], home, join(home, "agent"));
  const pcEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: pc,
    P2W_RUNNER_DIR: join(pc, "runner"),
    P2W_RUNNER_HOME: join(pc, "install"),
    P2W_BIN_DIR: join(pc, "bin"),
    P2W_RUNNER_ALLOW_ROOT: "1",
    PI_OFFLINE: "1",
  };
  const service = { stop: async () => undefined } as { stop(): Promise<void> };
  t.after(async () => {
    await service.stop();
    await remote.close?.();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  // The scripts from Settings › Remote: their bytes match the SHA-256 the orchestrator names.
  const view = await json(call("/api/remote"));
  const current: string = view.maintenance.runner;
  assert.match(current, /^0\.0\.0\+[0-9a-f]{8}$/);
  assert.equal(view.maintenance.pi, "1.8.0");
  for (const name of ["install-runner.sh", "update-runner.sh", "update-pi.sh"]) {
    const res = await raw(`/api/remote/scripts/${name}`);
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get("content-disposition"), `attachment; filename="${name}"`);
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(res.headers.get("x-content-sha256"), createHash("sha256").update(body).digest("hex"));
    assert.ok(body.includes(name === "update-pi.sh" ? `PI_VERSION='1.8.0'\nPI_SHA256='${PI_SHA256}'` : `VERSION='${current}'`), name);
  }
  assert.equal((await raw("/api/remote/scripts/rm-rf.sh")).status, 404);

  // An older runner, installed and paired by its install script.
  const port = await freePort();
  assert.equal((await call("/api/remote/settings", { enabled: true, host: "127.0.0.1", port, pairingPort: 0 }, "PUT")).status, 200);
  const invitation = await json(call("/api/remote/invitations", { minutes: 5 }));
  const older = runnerScript("install-runner.sh", buildRunnerArchive({ version: "0.0.1-old" }));
  writeFileSync(join(root, "install-runner.sh"), older.bytes);
  // The invitation comes on stdin, never as an argument (T11.1/7).
  const installing = spawn("sh", [join(root, "install-runner.sh"), "--folder", project, "--name", "Build box", "--no-service"], { env: pcEnv, stdio: ["pipe", "pipe", "pipe"] });
  installing.stdin.end(`${invitation.invitation}\n`);
  let installOutput = "";
  installing.stdout.on("data", (chunk: Buffer) => (installOutput += chunk.toString()));
  installing.stderr.on("data", (chunk: Buffer) => (installOutput += chunk.toString()));
  const installed = new Promise<number | null>((resolve) => installing.on("exit", resolve));
  await until(async () => (await json(call("/api/remote"))).invitations.find((i: any) => i.id === invitation.id)?.pending, "the pairing request");
  const { deviceId } = await json(call(`/api/remote/invitations/${invitation.id}/confirm`, {}));
  assert.equal(await installed, 0, installOutput);
  assert.match(installOutput, /pi2web-runner 0\.0\.1-old is installed/);
  const launcher = join(pc, "install", "bin", "pi2web-runner");

  const runner = supervise(launcher, { ...pcEnv, P2W_RUNNER_SERVICE: "test" });
  service.stop = () => runner.stop();
  const device = (check: (d: any) => boolean, what: string) =>
    until(async () => (await json(call("/api/remote"))).devices.find((d: any) => d.id === deviceId && d.online && d.runner && check(d)), what, 60_000);
  const before = await device((d) => d.runner.software === "0.0.1-old", "the old runner");
  assert.deepEqual(before.runner.install, { installed: true, service: true, failedUpdate: null });
  assert.equal(before.runner.rights.maintenance, false);

  // Remote maintenance is off: the PC refuses the order and nothing changes.
  const off = await call(`/api/remote/devices/${deviceId}/update`, { target: "runner" });
  assert.equal(off.status, 409);
  assert.match(((await off.json()) as any).error, /Remote maintenance is off/);
  const list = await json(call(`/api/remote/devices/${deviceId}/pi`, { command: "list" }));
  assert.equal(list.exitCode, 0);

  // Turned on at the PC, the update goes through: staged, restarted, tried, confirmed.
  assert.equal(spawnSync(launcher, ["maintenance", "on"], { env: pcEnv }).status, 0);
  await device((d) => d.runner.rights.maintenance === true, "the switch in the status");
  const update = await call(`/api/remote/devices/${deviceId}/update`, { target: "runner" });
  const result: any = await update.json();
  assert.equal(update.status, 200, JSON.stringify(result));
  assert.equal(result.exitCode, 0, result.output);
  assert.equal(result.restart, true);
  assert.equal(result.version, current);
  assert.match(result.output, new RegExp(`Staged pi2web-runner ${current.replace("+", "\\+")}`));

  const after = await device((d) => d.runner.software === current, "the new version");
  assert.deepEqual(after.runner.install, { installed: true, service: true, failedUpdate: null });
  assert.equal(readlinkSync(join(pc, "install", "current")), `versions/${current}`);
  assert.ok(runner.state.exits.includes(75), runner.state.output);
  const audit = await json(call("/api/remote/audit"));
  assert.ok(audit.entries.some((e: any) => e.event === "device.maintenance" && e.script === "update-runner" && e.restart === true));

  // The same order again: nothing to do, no restart.
  const again = await json(call(`/api/remote/devices/${deviceId}/update`, { target: "runner" }));
  assert.equal(again.restart, false);
  assert.match(again.output, /installed already/);
});
