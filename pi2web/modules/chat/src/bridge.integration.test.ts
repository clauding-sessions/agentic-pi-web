// The chat routes with the bridge in the real system pi: the system prompt in
// the live state, and a session switch an extension command makes.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { BridgeHub } from "@pi2web/server";
import { has, realPiApp, skipWithoutPi as skip, stream } from "./test-support.ts";

let llm: MockLlm;
let home: string;
let hub: BridgeHub;

before(async () => {
  if (skip) return;
  llm = await startMockLlm();
  home = mkdtempSync(join(tmpdir(), "p2w-chat-bridge-"));
  writeMockAgentDir(join(home, "agent"), llm.baseUrl);
  hub = await BridgeHub.start({ warn() {} });
});
after(async () => {
  if (skip) return;
  await hub.close();
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

test("real pi: the live state carries pi's system prompt, unless the page asks without", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiApp(t, home, join(home, "agent"), hub);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as { sessionId: string };
  const full = (await (await call(`/api/agent/${sessionId}`)).json()) as { state: { systemPrompt?: unknown } };
  assert.equal(typeof full.state.systemPrompt, "string");
  assert.match(full.state.systemPrompt as string, /coding/);
  const lean = (await (await call(`/api/agent/${sessionId}?systemPrompt=0`)).json()) as { state: Record<string, unknown> };
  assert.equal("systemPrompt" in lean.state, false);
});

test("real pi: an extension command's new session moves the process; the old pages leave", { skip, timeout: 60_000 }, async (t) => {
  const agentDir = join(home, "agent-switch");
  cpSync(join(home, "agent"), agentDir, { recursive: true });
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    join(agentDir, "extensions", "switch.ts"),
    'export default function (pi) { pi.registerCommand("p2w-new", { description: "test", handler: async (_a, ctx) => { await ctx.newSession(); } }); }\n',
  );
  const { call, processes } = realPiApp(t, home, agentDir, hub);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as { sessionId: string };
  const proc = processes.get(sessionId);
  assert.ok(proc);
  const page = await stream(call, sessionId);
  await page.until(has("connected"));

  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "/p2w-new" });
  const deadline = Date.now() + 10_000;
  while (proc.sessionId === sessionId && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.notEqual(proc.sessionId, sessionId, "the process serves the new session");
  assert.equal(processes.get(sessionId), undefined);
  assert.equal(processes.get(proc.sessionId), proc);
  await page.closed;
  const state = (await (await call(`/api/agent/${proc.sessionId}?systemPrompt=0`)).json()) as { state: { sessionId: string } };
  assert.equal(state.state.sessionId, proc.sessionId);
});

type Entry = { id: string; parentId: string | null; type: string; message?: { role: string; content: unknown } };
const entries = async (call: (path: string, body?: unknown) => Response | Promise<Response>, id: string) =>
  ((await (await call(`/api/agent/${id}`, { type: "get_entries" })).json()) as { data: { entries: Entry[]; leafId: string | null } }).data;

test("real pi: Edit from here moves pi's leaf through the bridge; the next prompt branches inside the session", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiApp(t, home, join(home, "agent"), hub);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as { sessionId: string };
  const page = await stream(call, sessionId);
  await page.until(has("connected"));
  for (const message of ["first", "second"]) {
    const done = page.events.filter((e) => e.type === "prompt_done").length;
    await call(`/api/agent/${sessionId}`, { type: "prompt", message });
    await page.until((events) => events.filter((e) => e.type === "prompt_done").length > done);
  }
  const before = await entries(call, sessionId);
  const users = before.entries.filter((e) => e.type === "message" && e.message?.role === "user");
  assert.equal(users.length, 2);
  const second = users[1]!;

  // Edit the second prompt: pi goes back to before it, as pi's /tree does for a user message.
  const moved = (await (await call(`/api/agent/${sessionId}`, { type: "navigate_tree", targetId: second.id })).json()) as { data: { cancelled: boolean } };
  assert.deepEqual(moved.data, { cancelled: false });
  const after = await entries(call, sessionId);
  assert.equal(after.leafId, second.parentId);

  const done = page.events.filter((e) => e.type === "prompt_done").length;
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "second, edited" });
  await page.until((events) => events.filter((e) => e.type === "prompt_done").length > done);
  const branched = await entries(call, sessionId);
  const siblings = branched.entries.filter((e) => e.type === "message" && e.message?.role === "user" && e.parentId === second.parentId);
  assert.equal(siblings.length, 2, "both versions of the prompt stay in the session");
  await page.close();
});

test("real pi: the bridge's command is hidden and cannot be typed; pi's refusal reaches the page", { skip, timeout: 60_000 }, async (t) => {
  const { call } = realPiApp(t, home, join(home, "agent"), hub);
  const { sessionId } = (await (await call("/api/agent/new", { cwd: home, type: "ensure_session" })).json()) as { sessionId: string };
  const commands = (await (await call(`/api/agent/${sessionId}`, { type: "get_commands" })).json()) as { data: { commands: { name: string }[] } };
  assert.equal(commands.data.commands.some((c) => c.name.startsWith("p2w-bridge")), false);
  const typed = await call(`/api/agent/${sessionId}`, { type: "prompt", message: "/p2w-bridge aaaaaaaaaaaaaaaaaaaaaaaa" });
  assert.equal(typed.status, 400);
  const unknown = await call(`/api/agent/${sessionId}`, { type: "navigate_tree", targetId: "deadbeef" });
  assert.equal(unknown.status, 409);
  assert.match(((await unknown.json()) as { error: string }).error, /deadbeef|not found/i);
  assert.equal((await call(`/api/agent/${sessionId}`, { type: "navigate_tree", targetId: "../x" })).status, 400);
});
