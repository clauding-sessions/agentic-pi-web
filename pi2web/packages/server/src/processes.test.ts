import assert from "node:assert/strict";
import { test } from "node:test";
import { RpcClient, type RpcClientOptions } from "@pi2web/pi-rpc";
import { FAKE_PI } from "@pi2web/pi-rpc/testing";
import type { BridgeLink } from "./bridge.ts";
import { ProcessError, ProcessManager, childEnv, piStartError, type ProcessManagerOptions } from "./processes.ts";

const fakeClient = (o: RpcClientOptions) => new RpcClient({ ...o, command: process.execPath, args: [FAKE_PI, ...o.args] });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function manager(overrides: Partial<ProcessManagerOptions> = {}) {
  const warnings: string[] = [];
  const m = new ProcessManager({
    piPath: "/usr/bin/pi",
    env: { PATH: process.env.PATH },
    idleTimeoutMs: 0,
    maxProcesses: 5,
    log: { warn: (w) => warnings.push(w) },
    shutdownGraceMs: 500,
    createClient: fakeClient,
    ...overrides,
  });
  return { m, warnings };
}

test("starts pi with --session-id for a new session and reuses the process", async (t) => {
  const seen: string[][] = [];
  const { m } = manager({ createClient: (o) => (seen.push([...o.args]), fakeClient(o)) });
  t.after(() => m.closeAll());
  const [a, b] = await Promise.all([m.open({ cwd: "/tmp", sessionId: "s1" }), m.open({ cwd: "/tmp", sessionId: "s1" })]);
  assert.equal(a, b);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], ["--mode", "rpc", "--session-id", "s1"]);
  await m.open({ cwd: "/tmp", sessionId: "s2", sessionFile: "/x/s2.jsonl" });
  assert.deepEqual(seen[1], ["--mode", "rpc", "--session", "/x/s2.jsonl"]);
  assert.deepEqual(m.status().map((s) => s.sessionId).sort(), ["s1", "s2"]);
});

test("a new session without an id gets a fresh UUID", async (t) => {
  const { m } = manager();
  t.after(() => m.closeAll());
  const proc = await m.open({ cwd: "/tmp" });
  assert.match(proc.sessionId, /^[0-9a-f-]{36}$/);
});

test("stops idle processes, but not busy ones, and lease postpones the stop", async (t) => {
  const { m } = manager({ idleTimeoutMs: 300 });
  t.after(() => m.closeAll());
  const exits: [string, string][] = [];
  m.onExit((proc, reason) => exits.push([proc.sessionId, reason]));
  const idle = await m.open({ cwd: "/tmp", sessionId: "idle" });
  const busy = await m.open({ cwd: "/tmp", sessionId: "busy" });
  await busy.client.request({ type: "hold" });
  assert.ok(m.lease("idle"));
  await sleep(200);
  assert.ok(m.lease("idle"));
  await sleep(200);
  assert.ok(m.get("idle"), "the lease kept it");
  await sleep(400);
  assert.equal(m.get("idle"), undefined);
  assert.ok(m.get("busy"));
  assert.deepEqual(exits, [["idle", "stopped"]]);
  assert.equal(idle.client.running, false);
  assert.equal(m.lease("idle"), false);
});

test("at the limit the least recently used idle session makes room; busy ones never do", async (t) => {
  const { m } = manager({ maxProcesses: 2 });
  t.after(() => m.closeAll());
  const a = await m.open({ cwd: "/tmp", sessionId: "a" });
  await sleep(5);
  await m.open({ cwd: "/tmp", sessionId: "b" });
  await m.open({ cwd: "/tmp", sessionId: "c" });
  assert.equal(a.client.running, false);
  assert.deepEqual(m.status().map((s) => s.sessionId).sort(), ["b", "c"]);
  await m.get("b")?.client.request({ type: "hold" });
  await m.get("c")?.client.request({ type: "hold" });
  await assert.rejects(m.open({ cwd: "/tmp", sessionId: "d" }), ProcessError);
});

test("an open dialog counts as busy until answered", async (t) => {
  const { m } = manager();
  t.after(() => m.closeAll());
  const proc = await m.open({ cwd: "/tmp", sessionId: "d" });
  const asked = new Promise<string>((resolve) => proc.client.onUiRequest((r) => resolve(r.id)));
  const answer = proc.client.request({ type: "ask" });
  const id = await asked;
  assert.ok(proc.busy);
  await m.respondUi(proc, id, { value: "A" });
  await answer;
  assert.equal(proc.busy, false);
});

test("a process that ends on its own, cleanly, is no crash", async (t) => {
  const { m, warnings } = manager();
  t.after(() => m.closeAll());
  const reasons: string[] = [];
  m.onExit((_proc, reason) => reasons.push(reason));
  const started: string[] = [];
  m.onStart((proc) => started.push(proc.sessionId));
  const proc = await m.open({ cwd: "/tmp", sessionId: "q" });
  assert.deepEqual(started, ["q"]);
  await proc.client.request({ type: "quit" }).catch(() => {});
  await proc.client.exited;
  await sleep(10);
  assert.deepEqual(reasons, ["exited"]);
  assert.deepEqual(warnings, []);
});

test("a crash is reported, restarts on next use, and a crash loop is refused", async (t) => {
  const { m, warnings } = manager();
  t.after(() => m.closeAll());
  const crashes: string[] = [];
  m.onExit((proc, reason) => reason === "crashed" && crashes.push(proc.sessionId));
  for (let i = 0; i < 3; i++) {
    const proc = await m.open({ cwd: "/tmp", sessionId: "c" });
    await proc.client.request({ type: "crash" }).catch(() => {});
    await proc.client.exited;
    await sleep(10);
  }
  assert.deepEqual(crashes, ["c", "c", "c"]);
  assert.match(warnings[0] ?? "", /exited unexpectedly/);
  await assert.rejects(m.open({ cwd: "/tmp", sessionId: "c" }), /keeps crashing/);
});

test("a pi that cannot start is reported without its output", async () => {
  const { m, warnings } = manager({ createClient: (o) => new RpcClient({ ...o, command: "/bin/sh", args: ["-c", "echo secret-detail >&2; exit 1"] }) });
  await assert.rejects(m.open({ cwd: "/tmp", sessionId: "x" }), (e: unknown) => {
    assert.ok(e instanceof ProcessError);
    assert.equal(e.message, "pi could not start this session.");
    return true;
  });
  assert.match(warnings[0] ?? "", /secret-detail/);
  assert.equal(m.status().length, 0);
});

test("without pi, opening fails with a clear error", async () => {
  const { m } = manager({ piPath: undefined });
  await assert.rejects(m.open({ cwd: "/tmp" }), /pi is not available/);
});

test("the control process runs without a session and stays out of the limit", async (t) => {
  const seen: string[][] = [];
  const { m } = manager({ maxProcesses: 1, createClient: (o) => (seen.push([...o.args]), fakeClient(o)) });
  t.after(() => m.closeAll());
  const control = await m.control();
  assert.equal(await m.control(), control);
  assert.deepEqual(seen[0], ["--mode", "rpc", "--no-session"]);
  await m.open({ cwd: "/tmp", sessionId: "only" });
  assert.ok(control.client.running);
});

test("closeAll stops everything and refuses new processes", async () => {
  const { m } = manager();
  const a = await m.open({ cwd: "/tmp", sessionId: "a" });
  await m.closeAll();
  assert.equal(a.client.running, false);
  await assert.rejects(m.open({ cwd: "/tmp", sessionId: "b" }), /shutting down/);
});

test("pi's environment never contains Pi2Web settings or secrets", () => {
  const env = childEnv({ PATH: "/bin", P2W_PASSWORD: "x", P2W_PORT: "1", PI_WEB_PASSWORD: "y", ANTHROPIC_API_KEY: "k" });
  assert.deepEqual(env, { PATH: "/bin", ANTHROPIC_API_KEY: "k" });
});

test("a prompt that starts a run counts as busy before agent_start arrives", async (t) => {
  const { m } = manager({ maxProcesses: 1 });
  t.after(() => m.closeAll());
  const a = await m.open({ cwd: "/tmp", sessionId: "a" });
  // The fake pi answers "started" and emits agent_start only 500 ms later.
  await a.client.request({ type: "hold_late" });
  assert.equal(a.busy, true);
  await assert.rejects(m.open({ cwd: "/tmp", sessionId: "b" }), ProcessError);
});

test("pi's own reason for not starting reaches the user, without colors", () => {
  const stderr = '\u001b[31mError: Failed to load extension "/x/bad.ts": broken\u001b[0m\nHint: Start without extensions using "pi -ne".\nmore\n';
  assert.equal(piStartError(stderr), 'Error: Failed to load extension "/x/bad.ts": broken Hint: Start without extensions using "pi -ne".');
  assert.equal(piStartError("Error: only this\nsomething else"), "Error: only this");
  assert.equal(piStartError("Segmentation fault"), undefined);
  assert.equal(piStartError(`Error: ${"x".repeat(600)}`)?.length, 500);
});

test("a dialog asked before pi reads commands fails the start with the reason; one with a timeout is waited for", async (t) => {
  const asks = manager({ baseArgs: ["--ask-at-start"] }).m;
  t.after(() => asks.closeAll());
  const started = Date.now();
  await assert.rejects(asks.open({ cwd: "/tmp", sessionId: "a" }), (error: unknown) => {
    assert.ok(error instanceof ProcessError);
    assert.match(error.message, /extension asks a question while the session starts \("Trust this folder\?"\)/);
    return true;
  });
  assert.ok(Date.now() - started < 5_000, "at once, not after the start timeout");
  assert.equal(asks.get("a"), undefined);

  const waits = manager({ baseArgs: ["--ask-at-start-timeout"] }).m;
  t.after(() => waits.closeAll());
  const proc = await waits.open({ cwd: "/tmp", sessionId: "b" });
  assert.equal(proc.ready, true);
});

test("a fork starts pi with --fork and the new session's id", async (t) => {
  const seen: string[][] = [];
  const { m } = manager({ createClient: (o) => (seen.push([...o.args]), fakeClient(o)) });
  t.after(() => m.closeAll());
  const proc = await m.open({ forkFrom: "/x/source.jsonl", cwd: "/tmp", sessionId: "copy" });
  assert.deepEqual(seen[0], ["--mode", "rpc", "--fork", "/x/source.jsonl", "--session-id", "copy"]);
  assert.equal(proc.created, false, "a copy is no new session to name");
  assert.equal(m.get("copy"), proc);
});

test("replaceSession moves a process to the session pi switched to", async (t) => {
  const { m } = manager();
  t.after(() => m.closeAll());
  const replaced: [string, string][] = [];
  m.onReplace((proc, previous) => replaced.push([previous, proc.sessionId]));
  const proc = await m.open({ cwd: "/tmp", sessionId: "source" });
  const other = await m.open({ cwd: "/tmp", sessionId: "other" });
  m.replaceSession(proc, "copy", "/x/copy.jsonl");
  assert.equal(m.get("source"), undefined);
  assert.equal(m.get("copy"), proc);
  assert.equal(proc.sessionFile, "/x/copy.jsonl");
  assert.deepEqual(replaced, [["source", "copy"]]);
  assert.throws(() => m.replaceSession(proc, "other", undefined), ProcessError);
  assert.equal(m.get("other"), other);
  // The source opens again in a process of its own.
  const reopened = await m.open({ cwd: "/tmp", sessionId: "source" });
  assert.notEqual(reopened, proc);
  // An exit after the move is the copy's.
  const exits: string[] = [];
  m.onExit((p) => exits.push(p.sessionId));
  await m.close("copy");
  await sleep(50);
  assert.deepEqual(exits, ["copy"]);
  assert.equal(m.get("source"), reopened);
});

test("every process gets the bridge's arguments and environment, and its link is released when it ends", async (t) => {
  const seen: RpcClientOptions[] = [];
  const released: string[] = [];
  let n = 0;
  const bridge = {
    launch: () => {
      const id = `link-${++n}`;
      return { args: ["--extension", "/b/index.ts"], env: { P2W_BRIDGE: `/b/${id}.json` }, link: { dispose: () => released.push(id) } as unknown as BridgeLink };
    },
  };
  const { m } = manager({ env: { PATH: process.env.PATH, KEEP: "1" }, baseArgs: ["--base"], bridge, createClient: (o) => (seen.push(o), fakeClient(o)) });
  t.after(() => m.closeAll());
  const proc = await m.open({ cwd: "/tmp", sessionId: "s1" });
  await m.control();
  assert.deepEqual(seen.map((o) => o.args), [
    ["--mode", "rpc", "--base", "--extension", "/b/index.ts", "--session-id", "s1"],
    ["--mode", "rpc", "--base", "--extension", "/b/index.ts", "--no-session"],
  ]);
  assert.deepEqual(seen[0]?.env, { PATH: process.env.PATH, KEEP: "1", P2W_BRIDGE: "/b/link-1.json" });
  assert.ok(proc.bridge);
  await m.close("s1");
  await proc.client.exited;
  await sleep(20);
  assert.deepEqual(released, ["link-1"]);
});

test("a process whose bridge cannot be prepared does not start (fail closed)", async (t) => {
  let started = 0;
  const { m, warnings } = manager({
    bridge: {
      launch: () => {
        throw new Error("ENOSPC: /tmp/p2w-bridge-x/secret.json");
      },
    },
    createClient: (o) => (started++, fakeClient(o)),
  });
  t.after(() => m.closeAll());
  await assert.rejects(m.open({ cwd: "/tmp", sessionId: "s1" }), (e: unknown) => e instanceof ProcessError && e.message === "Pi2Web could not prepare this session.");
  assert.equal(started, 0);
  assert.deepEqual(warnings, ["the bridge could not be prepared for a pi process"]);
});
