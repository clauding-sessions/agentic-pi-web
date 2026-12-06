// The bridge extension in the real system pi (skipped without pi): it connects
// before pi answers its first command, serves the server's requests, keeps its
// key from everything pi runs, and comes back when pi replaces the session.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { ENV_KEY_FILE, TO_BRIDGE } from "@pi2web/bridge";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { WORKFLOW_RUN_META_TYPE } from "@pi2web/shared/workflow-session";
import { z } from "zod";
import { BridgeHost } from "@pi2web/bridge/host";
import { ProcessManager } from "./processes.ts";
import { skipWithoutPi, systemPi } from "./testing.ts";

let llm: MockLlm;
let home: string;
let bridge: BridgeHost;
let processes: ProcessManager;
const log = { warn() {} };

before(async () => {
  if (skipWithoutPi) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-bridge-it-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
  bridge = new BridgeHost({ log });
  processes = new ProcessManager({
    piPath: systemPi,
    bridge,
    env: { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), PI_OFFLINE: "1" },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log,
  });
});

after(async () => {
  if (skipWithoutPi) return;
  await processes.closeAll();
  await bridge.close();
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const SystemPrompt = z.object({ systemPrompt: z.string() });

test("the bridge is connected when pi is ready, and answers for its session", { skip: skipWithoutPi }, async () => {
  const proc = await processes.open({ cwd: home, sessionId: "019a0000-0000-7000-8000-000000000001" });
  assert.equal(proc.bridge?.connected, true);
  assert.equal(proc.bridge.session?.id, proc.sessionId);
  assert.equal(proc.bridge.session?.file, proc.sessionFile);
  assert.equal(proc.bridge.session?.reason, "startup");
  assert.equal(existsSync(proc.bridge.env[ENV_KEY_FILE]!), false, "the bridge deleted its key file");
  const { systemPrompt } = await proc.bridge.request(TO_BRIDGE.systemPrompt, undefined, SystemPrompt);
  assert.match(systemPrompt, /\S/);
  assert.ok(processes.all().find((p) => p.sessionId === proc.sessionId)?.bridge?.connected);
});

test("nothing pi runs sees the bridge's variables", { skip: skipWithoutPi }, async () => {
  const proc = await processes.open({ cwd: home, sessionId: "019a0000-0000-7000-8000-000000000002" });
  const result = (await proc.client.request({ type: "bash", command: "env" })) as { output: string };
  assert.match(result.output, /PATH=/);
  assert.doesNotMatch(result.output, /P2W_/);
});

test("pi's new session gets a new bridge instance on the same key", { skip: skipWithoutPi }, async () => {
  const proc = await processes.open({ cwd: home, sessionId: "019a0000-0000-7000-8000-000000000003" });
  const changes: boolean[] = [];
  proc.bridge!.onChange((connected) => changes.push(connected));
  await proc.client.request({ type: "new_session" });
  assert.equal(await proc.bridge!.waitConnected(5_000), true);
  assert.equal(proc.bridge!.session?.reason, "new");
  assert.notEqual(proc.bridge!.session?.id, "019a0000-0000-7000-8000-000000000003");
  assert.deepEqual(changes, [false, true]);
  await proc.bridge!.request(TO_BRIDGE.ping, undefined, z.object({ pong: z.literal(true) }));
});

test("the control process has the bridge too; a stopped process's key is gone", { skip: skipWithoutPi }, async () => {
  const control = await processes.control();
  assert.equal(control.bridge?.connected, true);
  const proc = await processes.open({ cwd: home, sessionId: "019a0000-0000-7000-8000-000000000004" });
  const link = proc.bridge!;
  await processes.close(proc.sessionId);
  await proc.client.exited;
  assert.equal(link.connected, false);
});

test("a workflow agent's chosen MCP servers: only they start and connect, pi's own MCP stays off (T9.3/4)", { skip: skipWithoutPi }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "p2w-mcp-choice-"));
  try {
    const marker = join(dir, "other-started");
    const echo = fileURLToPath(new URL("../../../modules/settings/src/mcp-echo-server.test-support.ts", import.meta.url));
    writeFileSync(join(home, "agent", "mcp.json"), JSON.stringify({
      mcpServers: {
        echo: { command: process.execPath, args: [echo], exposure: "direct" },
        other: { command: process.execPath, args: ["-e", `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`], exposure: "direct" },
      },
    }));
    const id = "019a0000-0000-7000-8000-0000000000e1";
    const file = join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
    const snapshot = { version: 1, appendSystemPrompt: [], tools: ["read"], loadSkills: false, loadExtensions: false, mcp: true, mcpServers: ["echo"] };
    writeFileSync(file, [
      { type: "session", version: 3, id, timestamp: "2026-01-01T00:00:00.000Z", cwd: dir },
      { type: "custom", customType: WORKFLOW_RUN_META_TYPE, id: "aaaaaaaa", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", data: { version: 1, workflowId: "wf1", executionId: "e1", nodeName: "Agent", subagentPolicy: { mode: "none" }, resourceSnapshot: snapshot } },
    ].map((line) => JSON.stringify(line)).join("\n") + "\n");
    const proc = await processes.open({ sessionFile: file, cwd: dir, sessionId: id });
    const Tools = z.array(z.object({ name: z.string(), active: z.boolean() }));
    let tools: z.infer<typeof Tools> = [];
    for (let i = 0; i < 100 && !tools.some((t) => t.name === "mcp__echo__echo"); i++) {
      tools = await proc.bridge!.request(TO_BRIDGE.toolsGet, undefined, Tools);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(tools.some((t) => t.name === "mcp__echo__echo" && t.active), JSON.stringify(tools));
    assert.ok(!tools.some((t) => t.name.startsWith("mcp__other")));
    assert.equal(existsSync(marker), false, "a server not chosen never starts");
    await processes.close(id);
  } finally {
    rmSync(join(home, "agent", "mcp.json"), { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
