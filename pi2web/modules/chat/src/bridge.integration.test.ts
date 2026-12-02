// What the chat routes take from the bridge, against the real system pi: the
// system prompt in the live state, and a session switch an extension command
// made by itself (RPC says nothing about it).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { has, realPiApp, skipWithoutPi as skip, stream } from "./test-support.ts";

let llm: MockLlm;
let home: string;
let agentDir: string;

const SWITCH_EXTENSION = `
export default function (pi) {
  pi.registerCommand("switch-new", { handler: async (_args, ctx) => { await ctx.newSession(); } });
}
`;

before(async () => {
  if (skip) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-chat-bridge-"));
  agentDir = join(home, "agent");
  writeMockAgentDir(agentDir, llm.baseUrl);
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(join(agentDir, "extensions", "switch.js"), SWITCH_EXTENSION);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

test("real pi: the live state carries pi's system prompt unless the page declines it", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiApp(t, home, agentDir);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as { sessionId: string };
  const full = (await (await call(`/api/agent/${sessionId}`)).json()) as { state: { systemPrompt?: string } };
  assert.ok((full.state.systemPrompt ?? "").length > 100);
  const lean = (await (await call(`/api/agent/${sessionId}?systemPrompt=0`)).json()) as { state: Record<string, unknown> };
  assert.equal("systemPrompt" in lean.state, false);
  const viaCommand = (await (await call(`/api/agent/${sessionId}`, { type: "get_state" })).json()) as { data: { systemPrompt?: string } };
  assert.equal(viaCommand.data.systemPrompt, full.state.systemPrompt);
});

test("real pi: a session an extension command switched to is followed", { skip, timeout: 60_000 }, async (t) => {
  const { call, processes } = realPiApp(t, home, agentDir);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as { sessionId: string };
  const page = await stream(call, sessionId);
  await page.until(has("connected"));
  const proc = processes.get(sessionId);
  assert.ok(proc);
  const sent = (await (await call(`/api/agent/${sessionId}`, { type: "prompt", message: "/switch-new" })).json()) as { success: boolean };
  assert.equal(sent.success, true);
  const deadline = Date.now() + 10_000;
  while (proc.sessionId === sessionId && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.notEqual(proc.sessionId, sessionId, "the process serves the new session");
  assert.equal(processes.get(sessionId), undefined, "and no longer the old one");
  assert.equal(processes.get(proc.sessionId), proc);
  const state = (await proc.client.request({ type: "get_state" })) as { sessionId: string };
  assert.equal(state.sessionId, proc.sessionId);
  await page.close();
});
