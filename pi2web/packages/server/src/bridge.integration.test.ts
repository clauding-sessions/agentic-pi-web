// The bridge extension (packages/bridge) in the real system pi, started by the
// process manager: the roundtrip extension ↔ server (T7.1). Skipped when pi is not installed.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { BridgeHub } from "@pi2web/bridge";
import { writeMockAgentDir } from "@pi2web/pi-rpc/testing";
import { ProcessManager } from "./processes.ts";
import { skipWithoutPi, systemPi } from "./testing.ts";

const ENV_TOKEN = "P2W_BRIDGE_TOKEN";

let home: string;
let hub: BridgeHub;
let processes: ProcessManager;
const warnings: string[] = [];

before(async () => {
  if (skipWithoutPi) return;
  home = mkdtempSync(join(tmpdir(), "p2w-bridge-"));
  const agentDir = join(home, "agent");
  // No model call happens here; the agent dir only needs to be valid.
  writeMockAgentDir(agentDir, "http://127.0.0.1:9");
  mkdirSync(join(home, "project"));
  writeFileSync(join(home, "project", "AGENTS.md"), "Marker: bridge-roundtrip-7f3a\n");
  hub = await BridgeHub.open({ log: { warn: (message) => warnings.push(message) } });
  processes = new ProcessManager({
    piPath: systemPi,
    env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
    bridge: hub,
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log: { warn: (message) => warnings.push(message) },
  });
});

after(async () => {
  if (skipWithoutPi) return;
  await processes.closeAll();
  await hub.close();
  rmSync(home, { recursive: true, force: true });
});

test("pi's bridge connects before pi answers, and answers the server", { skip: skipWithoutPi }, async () => {
  const proc = await processes.open({ cwd: join(home, "project") });
  const bridge = proc.bridge!;
  assert.equal(bridge.connected, true, "pi awaits session_start, where the bridge connects");
  assert.equal(await bridge.ping(), proc.sessionId);
  assert.equal(bridge.session?.reason, "startup");
  assert.equal(bridge.session?.sessionId, proc.sessionId);
  assert.equal(bridge.session?.cwd, join(home, "project"));
  assert.match(await bridge.systemPrompt(), /Marker: bridge-roundtrip-7f3a/);
  assert.equal(processes.status().find((p) => p.sessionId === proc.sessionId)?.bridge, true);

  // A session switch inside pi reaches the server through the bridge.
  const switched = new Promise((resolve) => bridge.onSession(resolve));
  await proc.client.request({ type: "new_session" });
  const session = (await switched) as { reason: string; sessionId: string };
  assert.equal(session.reason, "new");
  assert.notEqual(session.sessionId, proc.sessionId);
  assert.equal(await bridge.ping(), session.sessionId);

  await processes.close(proc.sessionId);
  await proc.client.exited;
  assert.equal(bridge.connected, false);
  assert.equal(hub.size, 0, "the token is forgotten with its process");
});

test("the token reaches no command pi runs, and is spent once the bridge is connected", { skip: skipWithoutPi }, async () => {
  const proc = await processes.open({ cwd: join(home, "project") });
  const result = (await proc.client.request({ type: "bash", command: 'echo "[$P2W_BRIDGE_TOKEN][$P2W_BRIDGE_SOCKET]"' })) as { output: string };
  assert.equal(result.output.trim(), "[][]");

  // The same user can still read pi's initial environment (Linux shows it in /proc).
  if (process.platform !== "linux") return;
  const environ = readFileSync(`/proc/${proc.client.pid}/environ`, "utf8").split("\0");
  const token = environ.find((entry) => entry.startsWith(`${ENV_TOKEN}=`))?.slice(ENV_TOKEN.length + 1);
  assert.ok(token);
  warnings.length = 0;
  const socket = connect(hub.socketPath);
  socket.on("error", () => {});
  socket.write(`${JSON.stringify({ type: "hello", protocol: 1, token, pid: 1 })}\n`);
  let answered = false;
  socket.on("data", () => (answered = true));
  await new Promise((resolve) => socket.once("close", resolve));
  assert.equal(answered, false);
  assert.deepEqual(warnings, ["refused a bridge connection: unknown or spent token"]);
  assert.equal(proc.bridge!.connected, true, "the real bridge keeps its connection");
});

test("the control process has a bridge too", { skip: skipWithoutPi }, async () => {
  const control = await processes.control();
  assert.equal(control.bridge?.connected, true);
  assert.equal(typeof (await control.bridge!.systemPrompt()), "string");
});
