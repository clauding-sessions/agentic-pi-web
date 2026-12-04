/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
// Pi Web's lib/workflows/proxy.test.mjs (12 §2): the workflow API is behind
// the login; health is reachable without it and then says only its status.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AuthThrottle, Authenticator, DebugRegistry, ProcessManager, createApp, loadConfig, type ServerContext } from "@pi2web/server";
import { createWorkflowsModule } from "./index.ts";

const TOKEN = "t".repeat(43);
const log = { info() {}, warn() {}, error() {} };

function setup(t: { after(fn: () => unknown): void }, options: { stateIsFile?: boolean } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "p2w-workflows-auth-")));
  const stateDir = join(base, "state");
  if (options.stateIsFile) writeFileSync(stateDir, "");
  const module = createWorkflowsModule({ shutdownGraceMs: 0 });
  const ctx: ServerContext = {
    config: loadConfig({ HOME: base, P2W_STATE_DIR: stateDir, PI_CODING_AGENT_DIR: join(base, "agent") }),
    auth: new Authenticator(TOKEN, randomBytes(32)),
    throttle: new AuthThrottle(),
    log,
    pi: { ok: true, path: "/usr/bin/pi", version: "1.7.0" },
    processes: new ProcessManager({ piPath: undefined, env: {}, idleTimeoutMs: 0, maxProcesses: 1, log }),
    debug: new DebugRegistry(),
    version: "test",
  };
  const app = createApp(ctx, [module]);
  t.after(async () => {
    await module.close?.();
    rmSync(base, { recursive: true, force: true });
  });
  const request = async (path: string, headers: Record<string, string> = {}) => {
    const res = await app.request(`http://127.0.0.1${path}`, { headers: { host: "127.0.0.1", ...headers } });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { request, cookie: `p2w_session=${ctx.auth.issueSession()}` };
}

test("the workflow API needs the login; health without it says only its status", async (t) => {
  const { request, cookie } = setup(t);
  assert.equal((await request("/api/workflows")).status, 401);
  assert.equal((await request("/api/workflows/settings")).status, 401);
  assert.equal((await request("/api/workflows/executions/events")).status, 401);

  // A header claiming a login changes nothing.
  const anonymous = await request("/api/workflows/health", { "x-pi-web-authenticated": "1" });
  assert.ok(anonymous.status === 200 || anonymous.status === 503);
  assert.deepEqual(Object.keys(anonymous.body), ["status"]);

  const signedIn = await request("/api/workflows/health", { cookie });
  assert.equal(signedIn.body.pid, process.pid);
  assert.equal(typeof signedIn.body.running, "number");
  assert.equal((await request("/api/workflows", { cookie })).status, 200);
});

test("a service that cannot start answers 503, and health says error", async (t) => {
  const { request, cookie } = setup(t, { stateIsFile: true });
  assert.deepEqual(await request("/api/workflows/health"), { status: 503, body: { status: "error" } });
  assert.deepEqual(await request("/api/workflows/health", { cookie }), { status: 503, body: { status: "error" } });
  const listed = await request("/api/workflows", { cookie });
  assert.deepEqual([listed.status, listed.body.code], [503, "manager_unavailable"]);
});
