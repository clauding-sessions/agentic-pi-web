// The bridge in a real pi (P2W_PI_BIN or `pi` on PATH) started by the process
// manager: it connects before pi's first answer, answers for the session, keeps
// its key away from the commands pi runs, and holds an idle session that an
// extension marked live.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { BridgeHost } from "@pi2web/bridge";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { ProcessManager, type ProcessManagerOptions } from "./processes.ts";
import { skipWithoutPi as skip, systemPi } from "./testing.ts";

let llm: MockLlm;
let home: string;
let agentDir: string;
let host: BridgeHost;
const warnings: string[] = [];

// Pi Web's documented liveness contract, as a third-party extension uses it.
const LIVE_EXTENSION = `
import { existsSync } from "node:fs";
export default function (pi) {
  let release = () => {};
  pi.on("session_start", (_event, ctx) => {
    const liveness = globalThis[Symbol.for("@agegr/pi-web/session-liveness/v1")];
    release = liveness?.version === 1
      ? liveness.register({ name: "jobs", sessionId: ctx.sessionManager.getSessionId(), isActive: () => existsSync(process.env.LIVE_FLAG) })
      : () => {};
  });
  pi.on("session_shutdown", () => release());
}
`;

before(async () => {
  if (skip) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-bridge-"));
  agentDir = join(home, "agent");
  writeMockAgentDir(agentDir, llm.baseUrl);
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(join(agentDir, "extensions", "live.js"), LIVE_EXTENSION);
  host = await BridgeHost.start({ log: { warn: (message) => warnings.push(message) } });
});
after(async () => {
  if (skip) return;
  await host.close();
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

function manager(options: Partial<ProcessManagerOptions> = {}): ProcessManager {
  return new ProcessManager({
    piPath: systemPi,
    env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", LIVE_FLAG: join(home, "live") },
    bridge: host,
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log: { warn: (message) => warnings.push(message) },
    ...options,
  });
}

test("real pi: the bridge is there at the first answer and speaks for the session", { skip, timeout: 60_000 }, async () => {
  const m = manager();
  const sessionId = "5f0c2a9e-0000-4000-8000-0000000000b1";
  const proc = await m.open({ cwd: home, sessionId });
  assert.ok(proc.bridge?.open, "connected during session_start");
  assert.equal(proc.bridge.pid, proc.client.pid);
  assert.deepEqual(await proc.bridge.request("ping"), { sessionId });
  const { systemPrompt } = await proc.bridge.request("get_system_prompt");
  assert.ok(systemPrompt.length > 100, "pi's own system prompt");

  // The control process has one too (T6.2 asks it about providers).
  const control = await m.control();
  assert.ok(control.bridge?.open);
  await m.closeAll();
  assert.equal(proc.bridge.open, false, "closed with pi");
  assert.deepEqual(warnings, []);
});

test("real pi: commands pi runs never see the bridge's key", { skip, timeout: 60_000 }, async () => {
  const m = manager();
  const proc = await m.open({ cwd: home, sessionId: "5f0c2a9e-0000-4000-8000-0000000000b2" });
  assert.ok(proc.bridge?.open);
  const result = (await proc.client.request({ type: "bash", command: "env | grep -c '^P2W_'; echo done" })) as { output: string };
  assert.match(result.output, /^0\ndone/, "no P2W_ variable reaches a command");
  // pi's initial environment (/proc/<pid>/environ) still names the key file: it is gone.
  const environPath = `/proc/${proc.client.pid}/environ`;
  const keyFile = existsSync(environPath) ? /P2W_BRIDGE_KEY_FILE=([^\0]+)/.exec(readFileSync(environPath, "utf8"))?.[1] : undefined;
  if (keyFile) assert.equal(existsSync(keyFile), false);
  await m.closeAll();
});

test("real pi: an idle session stays while an extension says it is live", { skip, timeout: 60_000 }, async () => {
  const flag = join(home, "live");
  writeFileSync(flag, "");
  const m = manager({ idleTimeoutMs: 300 });
  const sessionId = "5f0c2a9e-0000-4000-8000-0000000000b3";
  const proc = await m.open({ cwd: home, sessionId });
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  assert.equal(m.get(sessionId), proc, "kept past several idle periods");
  rmSync(flag);
  const exited = await Promise.race([proc.client.exited.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 5_000))]);
  assert.equal(exited, true, "stopped once nothing holds it");
  await m.closeAll();
});
