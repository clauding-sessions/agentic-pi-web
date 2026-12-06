/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// Tool permissions against the real system pi (T7.4): the bridge asks the
// server before each call, so `rm -rf` is asked about by default (pi's own
// dialog, answered like any extension's), blocked without a dialog by a deny
// rule, allowed for the rest of the session on request (also after the
// server restarts, T7.4/3), and Stop closes the dialog and denies.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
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
  home = mkdtempSync(join(tmpdir(), "p2w-permissions-real-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
});
after(async () => {
  if (skip) return;
  await llm.close();
  // The session list's index is written 5 s after a scan, which under load can meet this removal.
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function until<T>(read: () => T | Promise<T>, what: string, ms = 30_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 600 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

function folderWithBuild(name: string): string {
  const cwd = join(home, name);
  mkdirSync(join(cwd, "build"), { recursive: true });
  return cwd;
}

const toolResults = async (call: any, id: string) => (await json(call(`/api/sessions/${id}`))).context.messages.filter((m: any) => m.role === "toolResult");

test("real pi: rm -rf is asked about by default; Deny blocks it, Allow runs it", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const cwd = folderWithBuild("ask");
  const { sessionId } = await json(call("/api/agent/new", { cwd, type: "prompt", message: "run rm -rf build" }));
  const dialog = await until(() => [...(processes.get(sessionId)?.dialogs.values() ?? [])][0] as any, "the dialog");
  assert.equal(dialog.method, "select");
  assert.equal(dialog.title, "Allow bash?\n\nrm -rf build");
  assert.deepEqual(dialog.options, ["Allow", "Allow in this session", "Deny"]);
  await call(`/api/agent/${sessionId}`, { type: "extension_ui_response", id: dialog.id, value: "Deny" });
  await settle(processes, sessionId);
  const [denied] = await toolResults(call, sessionId);
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /The user denied this tool call/);
  assert.ok(existsSync(join(cwd, "build")));

  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "run rm -rf build" });
  const again = await until(() => [...(processes.get(sessionId)?.dialogs.values() ?? [])][0] as any, "the second dialog");
  await call(`/api/agent/${sessionId}`, { type: "extension_ui_response", id: again.id, value: "Allow" });
  await settle(processes, sessionId);
  assert.equal((await toolResults(call, sessionId)).at(-1).isError, false);
  assert.equal(existsSync(join(cwd, "build")), false);
});

test("real pi: a deny rule blocks without asking; other commands run", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const settings = { version: 1, enabled: true, defaultAction: "allow", rules: [{ tool: "bash", pattern: "rm -*r*", action: "deny" }] };
  assert.equal((await call("/api/tool-permissions", { settings }, "PUT")).status, 200);
  t.after(() => rmSync(join(home, ".p2w-state", "tool-permissions.json"), { force: true }));
  const cwd = folderWithBuild("deny");
  const { sessionId } = await json(call("/api/agent/new", { cwd, type: "prompt", message: "run rm -fr build" }));
  await settle(processes, sessionId);
  const [blocked] = await toolResults(call, sessionId);
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /A Pi2Web permission rule blocks this call \(bash "rm -\*r\*"\)/);
  assert.ok(existsSync(join(cwd, "build")));
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "run echo fine" });
  await settle(processes, sessionId);
  const ran = (await toolResults(call, sessionId)).at(-1);
  assert.equal(ran.isError, false);
  assert.match(ran.content[0].text, /fine/);
});

test("real pi: allowed in this session, the same command runs again unasked, also after a restart; Stop closes a dialog and denies", { skip, timeout: 180_000 }, async (t) => {
  const first = realPiTestApp(t, [...MODULES], home, agentDir());
  const cwd = folderWithBuild("session");
  const { sessionId } = await json(first.call("/api/agent/new", { cwd, type: "prompt", message: "run rm -rf build/none" }));
  const dialog = await until(() => [...(first.processes.get(sessionId)?.dialogs.values() ?? [])][0] as any, "the dialog");
  await first.call(`/api/agent/${sessionId}`, { type: "extension_ui_response", id: dialog.id, value: "Allow in this session" });
  await settle(first.processes, sessionId);
  await first.call(`/api/agent/${sessionId}`, { type: "prompt", message: "run rm -rf build/none" });
  await settle(first.processes, sessionId);
  assert.deepEqual((await toolResults(first.call, sessionId)).map((r: any) => r.isError), [false, false]);
  await first.processes.closeAll();

  // A new server on the same state folder: the session keeps its allowance.
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "run rm -rf build/none" });
  await settle(processes, sessionId);
  assert.deepEqual((await toolResults(call, sessionId)).map((r: any) => r.isError), [false, false, false]);

  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "run rm -rf build" });
  await until(() => (processes.get(sessionId)?.dialogs.size ?? 0) > 0, "the dialog for another command");
  await call(`/api/agent/${sessionId}`, { type: "abort" });
  await settle(processes, sessionId);
  assert.equal(processes.get(sessionId)?.dialogs.size, 0);
  assert.ok(existsSync(join(cwd, "build")));
});
