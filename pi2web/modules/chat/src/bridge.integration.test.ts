// The chat routes with the bridge loaded into the real system pi: the
// session's system prompt reaches the page's state, also after a reload.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { BridgeHost } from "@pi2web/bridge";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiApp, skipWithoutPi as skip } from "./test-support.ts";

let llm: MockLlm;
let home: string;
let project: string;
let bridge: BridgeHost;

before(async () => {
  if (skip) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-chat-bridge-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
  project = join(home, "project");
  mkdirSync(project);
  // A context file pi puts into the system prompt.
  writeFileSync(join(project, "AGENTS.md"), "Marker p2w-bridge-7f3a for the test.\n");
  bridge = await BridgeHost.listen();
});
after(async () => {
  if (skip) return;
  await bridge.close();
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

type State = { running: boolean; state: { sessionId: string; systemPrompt?: string } };

test("real pi: the state carries the system prompt from the bridge, unless left out", { skip, timeout: 60_000 }, async (t) => {
  const { call, processes } = realPiApp(t, home, join(home, "agent"), bridge);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: project, type: "ensure_session" })).json()) as { sessionId: string };

  const full = (await (await call(`/api/agent/${sessionId}`)).json()) as State;
  assert.equal(full.state.sessionId, sessionId);
  assert.match(full.state.systemPrompt ?? "", /p2w-bridge-7f3a/);
  const lean = (await (await call(`/api/agent/${sessionId}?systemPrompt=0`)).json()) as State;
  assert.equal("systemPrompt" in lean.state, false);
  const viaCommand = (await (await call(`/api/agent/${sessionId}`, { type: "get_state" })).json()) as { data: { systemPrompt?: string } };
  assert.match(viaCommand.data.systemPrompt ?? "", /p2w-bridge-7f3a/);
  assert.equal(processes.status().find((p) => p.sessionId === sessionId)?.bridge, "connected");

  // Reload is a new pi with a new channel; the old secret is gone with the old pi.
  const oldChannel = processes.get(sessionId)?.bridge;
  writeFileSync(join(project, "AGENTS.md"), "Marker p2w-bridge-reloaded.\n");
  await call(`/api/agent/${sessionId}`, { type: "reload" });
  assert.equal(oldChannel?.state, "closed");
  const reloaded = (await (await call(`/api/agent/${sessionId}`)).json()) as State;
  assert.match(reloaded.state.systemPrompt ?? "", /p2w-bridge-reloaded/);

  await processes.close(sessionId);
  assert.equal(processes.get(sessionId), undefined);
  assert.equal(bridge.status().channels, 0);
});
