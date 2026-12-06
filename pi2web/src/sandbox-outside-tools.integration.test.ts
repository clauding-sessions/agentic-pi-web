/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// Tools outside the sandbox against the real system pi and bubblewrap (T14.7,
// T8.1/1): in a sandboxed session another extension's tool is asked about
// first ("outside the sandbox"), pi's own tools are not; Settings › Sandbox
// can let them run unasked; without the sandbox nothing is asked.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { findLauncher } from "@pi2web/sandbox";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

const skip = skipWithoutPi || (findLauncher(process.platform, process.env.PATH) ? false : "no sandbox program (bwrap) installed");

let llm: MockLlm;
let home: string;
const agentDir = () => join(home, "agent");
const project = () => join(home, "project");

const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request: any) => {
      const last = request.messages?.at(-1);
      if (last?.role === "tool") return ["Done"];
      const text = textOf(last);
      if (text === "boil") return { toolCalls: [{ name: "boil", arguments: {} }] };
      if (text.startsWith("run ")) return { toolCalls: [{ name: "bash", arguments: { command: text.slice(4) } }] };
      return ["Hi"];
    },
  });
  home = mkdtempSync(join(tmpdir(), "p2w-sandbox-outside-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
  mkdirSync(join(agentDir(), "extensions"));
  const tool = `pi.registerTool({ name: "boil", label: "boil", description: "Boils", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [{ type: "text", text: "boiled" }] }) });`;
  writeFileSync(join(agentDir(), "extensions", "kettle.ts"), `export default function (pi) {\n  ${tool}\n}\n`);
  mkdirSync(project());
});
after(async () => {
  if (skip) return;
  await llm.close();
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function until<T>(read: () => T, what: string, ms = 30_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const value = read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 600 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

const results = async (call: any, id: string): Promise<string[]> =>
  (await json(call(`/api/sessions/${id}`))).context.messages.filter((m: any) => m.role === "toolResult").map(textOf);

test("real pi: in the sandbox another extension's tool is asked about; pi's bash is not; Settings can let it run unasked", { skip, timeout: 180_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId } = await json(call("/api/agent/new", { cwd: project(), type: "prompt", message: "boil", sandbox: { enabled: true, network: false } }));
  const dialog: any = await until(() => [...(processes.get(sessionId)?.dialogs.values() ?? [])][0], "the dialog");
  assert.equal(dialog.title, "Allow boil outside the sandbox?");
  await call(`/api/agent/${sessionId}`, { type: "extension_ui_response", id: dialog.id, value: "Allow" });
  await settle(processes, sessionId);
  assert.deepEqual(await results(call, sessionId), ["boiled"]);

  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "run echo inside" });
  await settle(processes, sessionId);
  assert.match((await results(call, sessionId)).at(-1) ?? "", /inside/);

  const settings = { version: 1, folders: [], projects: [], outsideTools: "allow" };
  assert.equal((await call("/api/sandbox/settings", { settings }, "PUT")).status, 200);
  t.after(() => call("/api/sandbox/settings", { settings: { version: 1, folders: [], projects: [] } }, "PUT"));
  await call(`/api/agent/${sessionId}`, { type: "prompt", message: "boil" });
  await settle(processes, sessionId);
  assert.deepEqual((await results(call, sessionId)).at(-1), "boiled");
  assert.equal(processes.get(sessionId)?.dialogs.size, 0);
});

test("real pi: without the sandbox another extension's tool runs unasked", { skip, timeout: 120_000 }, async (t) => {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir());
  const { sessionId } = await json(call("/api/agent/new", { cwd: project(), type: "prompt", message: "boil" }));
  await settle(processes, sessionId);
  assert.deepEqual(await results(call, sessionId), ["boiled"]);
});
