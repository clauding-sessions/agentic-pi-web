// The process manager against the real system pi with a mock model.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { getState, prompt } from "@pi2web/pi-rpc";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { ProcessManager } from "./processes.ts";
import { resolvePiPath } from "@pi2web/pi-rpc";

const piPath = resolvePiPath(process.env);
const hasPi = piPath !== undefined && spawnSync(piPath, ["--version"]).status === 0;
let llm: MockLlm;
let home: string;

before(async () => {
  if (!hasPi) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-pm-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
});
after(async () => {
  if (!hasPi) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

test("real pi: a new session gets our id, is saved, and reopens from its file", { skip: !hasPi && "pi not installed" }, async () => {
  const m = new ProcessManager({
    piPath,
    baseArgs: ["--agent-dir", join(home, "agent")],
    env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1" },
    idleTimeoutMs: 0,
    maxProcesses: 4,
    log: { warn: () => {} },
  });
  const sessionId = "5f0c2a9e-0000-4000-8000-000000000001";
  const first = await m.open({ cwd: home, sessionId });
  const settled = new Promise<void>((resolve) => first.client.onEvent((e) => e.type === "agent_settled" && resolve()));
  await prompt(first.client, { message: "hello" });
  await settled;
  const state = await getState(first.client);
  assert.equal(state.sessionId, sessionId);
  assert.ok(state.sessionFile && existsSync(state.sessionFile), "pi wrote the session file");
  await m.close(sessionId);

  const reopened = await m.open({ cwd: home, sessionId, sessionFile: state.sessionFile });
  const again = await getState(reopened.client);
  assert.equal(again.sessionId, sessionId);
  assert.equal(again.messageCount, state.messageCount);
  await m.closeAll();
});
