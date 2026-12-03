/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// The composer's tool presets against the real system pi (T7.4): a pin set on
// a new session or by set_tools reaches pi's active tools through the bridge
// and stays in the session; Chat only starts pi without tools and sends the
// context files alone as the system prompt; clearing returns to defaultTools.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;
const agentDir = () => join(home, "agent");

const lastOf = (request: any): any => request.messages?.at(-1);
const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request: any) => {
      const last = lastOf(request);
      if (last?.role === "tool") return ["Done"];
      const text = textOf(last);
      if (text.startsWith("run ")) return { toolCalls: [{ name: "bash", arguments: { command: text.slice(4) } }] };
      return ["Hi"];
    },
  });
  home = mkdtempSync(join(tmpdir(), "p2w-presets-real-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  // The session list's index is written 5 s after a scan, which under load can meet this removal.
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 600 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

function folder(name: string, agents?: string): string {
  const cwd = join(home, name);
  mkdirSync(cwd, { recursive: true });
  if (agents !== undefined) writeFileSync(join(cwd, "AGENTS.md"), agents);
  return cwd;
}

const builtins = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const activeBuiltins = async (call: any, id: string): Promise<string[]> =>
  (await json(call(`/api/agent/${id}`, { type: "get_tools" }))).data.filter((t: any) => t.active && builtins.includes(t.name)).map((t: any) => t.name).sort();
const sentTools = (request: any): string[] => (request.tools ?? []).map((t: any) => t.function?.name ?? t.name).sort();
const systemOf = (request: any): string => textOf(request.messages.find((m: any) => m.role === "system" || m.role === "developer"));

test("real pi: Read-only on a new session, kept in the file and across a restart; clearing returns to the defaults", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const cwd = folder("read-only");
  const readOnly = ["read", "grep", "find", "ls"];
  const { sessionId } = await json(call("/api/agent/new", { cwd, type: "prompt", message: "run echo no", toolNames: readOnly }));
  await settle(processes, sessionId);
  assert.deepEqual(await activeBuiltins(call, sessionId), [...readOnly].sort());
  assert.deepEqual(sentTools(llm.requests.at(-2)).filter((name) => builtins.includes(name)), [...readOnly].sort());
  const detail = await json(call(`/api/sessions/${sessionId}`));
  assert.deepEqual(detail.toolNames, readOnly);
  const blocked = detail.context.messages.find((m: any) => m.role === "toolResult");
  assert.equal(blocked.isError, true, "bash is not there");

  await processes.close(sessionId);
  assert.deepEqual(await activeBuiltins(call, sessionId), [...readOnly].sort(), "the pin is applied at start");

  const cleared = await json(call(`/api/agent/${sessionId}`, { type: "set_tools" }));
  assert.deepEqual(cleared.data, { sessionId });
  assert.deepEqual(await activeBuiltins(call, sessionId), ["bash", "edit", "read", "write"]);
  assert.equal((await json(call(`/api/sessions/${sessionId}`))).toolNames, undefined);
  assert.equal((await call(`/api/agent/${sessionId}`, { type: "set_tools", toolNames: ["read", "kettle"] })).status, 400);
});

test("real pi: Chat only sends no tools and the context files alone; leaving it starts pi again", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const cwd = folder("chat-only", "Answer in haiku.");
  const { sessionId } = await json(call("/api/agent/new", { cwd, type: "prompt", message: "hello", toolNames: [] }));
  await settle(processes, sessionId);
  const request = llm.requests.at(-1);
  assert.deepEqual(sentTools(request), []);
  assert.equal(systemOf(request), "Answer in haiku.");
  assert.equal(processes.get(sessionId)?.relation, "chat-only");
  assert.deepEqual((await json(call(`/api/sessions/${sessionId}`))).toolNames, []);

  const left = await json(call(`/api/agent/${sessionId}`, { type: "set_tools", toolNames: ["read", "bash"] }));
  assert.deepEqual(left.data, { sessionId, recreated: true });
  assert.equal(processes.get(sessionId)?.relation, undefined);
  assert.deepEqual(await activeBuiltins(call, sessionId), ["bash", "read"]);
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "hello again" });
  await settle(processes, sessionId);
  assert.notEqual(systemOf(llm.requests.at(-1)), "Answer in haiku.", "pi's own prompt again");

  const back = await json(call(`/api/agent/${sessionId}`, { type: "set_tools", toolNames: [] }));
  assert.deepEqual(back.data, { sessionId, recreated: true });
  assert.equal(processes.get(sessionId)?.relation, "chat-only");
  assert.deepEqual(await activeBuiltins(call, sessionId), []);
});

test("real pi: a fresh session switched to Chat only before its first message keeps the pin", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const cwd = folder("fresh", "Only this.");
  const { sessionId } = await json(call("/api/agent/new", { cwd, type: "ensure_session" }));
  const changed = await json(call(`/api/agent/${sessionId}`, { type: "set_tools", toolNames: [] }));
  assert.deepEqual(changed.data, { sessionId, recreated: true });
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "hello" });
  await settle(processes, sessionId);
  assert.equal(systemOf(llm.requests.at(-1)), "Only this.");
  assert.deepEqual(sentTools(llm.requests.at(-1)), []);
});

test("real pi: a side chat takes a Read-only parent's tools, and Chat only from a Chat-only parent", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const cwd = folder("side", "Context only.");
  const { sessionId: readOnly } = await json(call("/api/agent/new", { cwd, type: "prompt", message: "hello", toolNames: ["read", "grep", "find", "ls"] }));
  await settle(processes, readOnly);
  const side = (await json(call(`/api/sessions/${readOnly}/fork`, { side: true }))).sessionId as string;
  await call(`/api/agent/${side}`, { type: "prompt", message: "and?" });
  await settle(processes, side);
  assert.deepEqual(sentTools(llm.requests.at(-1)), ["find", "grep", "ls", "read"], "no bash");
  assert.equal((await call(`/api/agent/${side}`, { type: "set_tools", toolNames: ["read", "bash"] })).status, 409);

  const { sessionId: chatOnly } = await json(call("/api/agent/new", { cwd, type: "prompt", message: "hello", toolNames: [] }));
  await settle(processes, chatOnly);
  const quiet = (await json(call(`/api/sessions/${chatOnly}/fork`, { side: true }))).sessionId as string;
  await call(`/api/agent/${quiet}`, { type: "prompt", message: "and?" });
  await settle(processes, quiet);
  assert.deepEqual(sentTools(llm.requests.at(-1)), []);
  assert.equal(systemOf(llm.requests.at(-1)), "Context only.");
});

test("real pi: moving in the tree keeps the pin over the tools the branch recorded", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const cwd = folder("tree");
  const { sessionId } = await json(call("/api/agent/new", { cwd, type: "prompt", message: "first" }));
  await settle(processes, sessionId);
  assert.deepEqual(await activeBuiltins(call, sessionId), ["bash", "edit", "read", "write"]);
  await call(`/api/agent/${sessionId}`, { type: "set_tools", toolNames: ["read", "grep"] });
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "second" });
  await settle(processes, sessionId);
  const { context } = await json(call(`/api/sessions/${sessionId}`));
  const moved = await call(`/api/agent/${sessionId}`, { type: "navigate_tree", targetId: context.entryIds[0] });
  assert.equal(moved.status, 200);
  assert.deepEqual(await activeBuiltins(call, sessionId), ["grep", "read"]);
});
