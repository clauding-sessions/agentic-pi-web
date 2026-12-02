// The bridge in the real system pi: pi loads the extension, which connects
// with its process's secret before pi answers RPC; the server asks it, and
// it tells the server. The secret stays out of pi's environment and out of
// the commands pi runs; a session replacement reconnects.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { z } from "zod";
import { getState } from "@pi2web/pi-rpc";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { BridgeHub } from "./bridge.ts";
import { ProcessManager } from "./processes.ts";
import { skipWithoutPi as skip, systemPi } from "./testing.ts";

let llm: MockLlm;
let home: string;

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ reply: () => ["ok"] });
  home = mkdtempSync(join(tmpdir(), "p2w-bridge-it-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const Ping = z.object({ pid: z.number(), sessionId: z.string().optional() });

function setup(t: { after(fn: () => unknown): void }) {
  const warnings: string[] = [];
  const log = { warn: (message: string) => warnings.push(message) };
  const bridge = new BridgeHub({ log });
  const processes = new ProcessManager({
    piPath: systemPi,
    env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), PI_OFFLINE: "1" },
    bridge,
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log,
  });
  t.after(async () => {
    await processes.closeAll();
    await bridge.close();
  });
  return { bridge, processes, warnings };
}

test("real pi: the bridge is connected when the session starts, and answers both ways", { skip, timeout: 60_000 }, async (t) => {
  const { bridge, processes, warnings } = setup(t);
  const proc = await processes.open({ cwd: home });
  const link = proc.bridge;
  assert.ok(link);
  assert.equal(link.connected, true, "connected before pi's first answer");

  const events: { name: string; data: unknown }[] = [];
  link.onEvent((name, data) => events.push({ name, data }));
  const ping = await link.request("ping", undefined, Ping);
  assert.equal(ping.pid, proc.client.pid, "the connection belongs to this process");
  assert.equal(ping.sessionId, proc.sessionId);

  const { systemPrompt } = await link.request("system_prompt", undefined, z.object({ systemPrompt: z.string() }));
  assert.match(systemPrompt, /pi/);

  // The handoff file is gone once read; only the socket stays in the directory.
  assert.deepEqual(readdirSync(bridge.dir), ["s"]);

  // A session replacement loads the extensions again: the bridge reconnects with what it kept.
  await proc.client.request({ type: "new_session" });
  const replaced = await getState(proc.client);
  assert.notEqual(replaced.sessionId, ping.sessionId);
  const again = await link.request("ping", undefined, Ping);
  assert.equal(again.pid, ping.pid);
  assert.equal(again.sessionId, replaced.sessionId);
  assert.deepEqual(
    events.map((e) => e.name),
    ["session_start"],
    "the new runtime announced itself",
  );
  assert.deepEqual(warnings, []);
});

test("real pi: the secret is in neither pi's environment nor its commands'", { skip, timeout: 60_000 }, async (t) => {
  const { processes } = setup(t);
  const proc = await processes.open({ cwd: home });
  // What pi runs for `!` and its bash tool: the variable naming the file is gone too.
  const result = (await proc.client.request({ type: "bash", command: "env" })) as { output: string };
  assert.match(result.output, /^PATH=/m);
  assert.doesNotMatch(result.output, /P2W_/);
  if (process.platform === "linux") {
    // pi's own start environment (readable by the user's processes) names only a file that no longer exists.
    const environ = readFileSync(`/proc/${proc.client.pid}/environ`, "utf8").split("\0");
    const handoff = environ.find((entry) => entry.startsWith("P2W_BRIDGE="))?.slice("P2W_BRIDGE=".length);
    assert.ok(handoff);
    assert.equal(existsSync(handoff), false);
    assert.deepEqual(
      environ.filter((entry) => entry.startsWith("P2W_")).map((entry) => entry.split("=")[0]),
      ["P2W_BRIDGE"],
      "the secret itself is only ever in the file",
    );
  }
});

test("real pi: the control process has the bridge; an ended process's link is released", { skip, timeout: 60_000 }, async (t) => {
  const { processes } = setup(t);
  const control = await processes.control();
  assert.equal((await control.bridge?.request("ping", undefined, Ping))?.pid, control.client.pid);

  const proc = await processes.open({ cwd: home });
  const link = proc.bridge;
  assert.ok(link);
  await processes.close(proc.sessionId);
  await proc.client.exited;
  assert.equal(link.connected, false);
  await assert.rejects(link.request("ping", undefined, Ping, { connectMs: 50 }), /not connected/);
});
