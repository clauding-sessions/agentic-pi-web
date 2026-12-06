/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// A new subagent's start options against the real system pi (T14.6): a
// `skills:` list puts those skills' texts into the child's prompt instead of
// pi's catalog; an `extensions:` list loads only the extensions it names;
// `codemode: on` gives the child Code mode; `inherit_context` hands it the
// parent's conversation; `input_files` reach it as documents with its task.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { subagentResolver } from "@pi2web/module-subagents";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;
const agentDir = () => join(home, "agent");
const quiet = { info() {}, warn() {}, error() {} };

const systemOf = (request: any): string => request.messages?.find((m: any) => m.role === "system")?.content ?? "";
const textOf = (message: any): string => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((p: any) => p.text ?? "").join(""));
const lastText = (request: any): string => textOf(request.messages?.at(-1));
const firstUser = (request: any): string => textOf(request.messages?.find((m: any) => m.role === "user"));
const toolNames = (request: any): string[] => (request.tools ?? []).map((tool: any) => tool.function?.name ?? tool.name).sort();
const childOf = (marker: string) => (request: any) => systemOf(request).includes(marker);

const CALLS: Record<string, Record<string, unknown>> = {
  "delegate skills": { subagent_type: "scholar", prompt: "study", description: "Study" },
  "delegate extensions": { subagent_type: "steeper", prompt: "steep", description: "Steep" },
  "delegate code": { subagent_type: "coder", prompt: "code", description: "Code" },
  "delegate chat code": { subagent_type: "talker", prompt: "talk", description: "Talk" },
  "remember the kettle, then delegate": { subagent_type: "heir", prompt: "carry on", description: "Heir" },
  "delegate files": { subagent_type: "coder", prompt: "read these", description: "Files", input_files: ["notes.txt"] },
  "delegate outside files": { subagent_type: "coder", prompt: "read these", description: "Outside", input_files: ["../secret.txt"] },
};

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request: any) => {
      if (["Scholar at work", "Steeper at work", "Coder at work", "Heir at work"].some((m) => systemOf(request).includes(m))) return ["Child done"];
      if (request.messages?.at(-1)?.role === "tool") return ["Done"];
      const call = CALLS[lastText(request)];
      return call ? { toolCalls: [{ name: "Agent", arguments: call }] } : ["Hi"];
    },
  });
  home = mkdtempSync(join(tmpdir(), "p2w-subagent-launch-"));
  writeMockAgentDir(agentDir(), llm.baseUrl);
  const agents = join(agentDir(), "agents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  const profile = (name: string, front: string, body: string) => writeFileSync(join(agents, `${name}.md`), `---\nname: ${name}\ndescription: ${name}\n${front}---\n${body}\n`);
  profile("scholar", "tools: read\nskills: tea-notes, missing-notes\n", "Scholar at work.");
  profile("steeper", "tools: read\nextensions: teapot\n", "Steeper at work.");
  profile("coder", "tools: read\ncodemode: on\n", "Coder at work.");
  profile("talker", "tools: none\ncodemode: on\n", "Talker at work.");
  profile("heir", "tools: read\ninherit_context: true\n", "Heir at work.");
  for (const skill of ["tea-notes", "coffee-notes"]) {
    mkdirSync(join(agentDir(), "skills", skill), { recursive: true });
    writeFileSync(join(agentDir(), "skills", skill, "SKILL.md"), `---\nname: ${skill}\ndescription: Notes on ${skill}\n---\nBody of ${skill}: steep three minutes.\n`);
  }
  mkdirSync(join(agentDir(), "extensions"));
  const tool = (name: string) => `pi.registerTool({ name: "${name}", label: "${name}", description: "${name}", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [{ type: "text", text: "ok" }] }) });`;
  writeFileSync(join(agentDir(), "extensions", "kettle.ts"), `export default function (pi) {\n  ${tool("boil")}\n}\n`);
  writeFileSync(join(agentDir(), "extensions", "teapot.ts"), `export default function (pi) {\n  ${tool("steep")}\n}\n`);
  mkdirSync(join(home, "work"));
  writeFileSync(join(home, "work", "notes.txt"), "Kettle notes: descale monthly.");
  writeFileSync(join(home, "secret.txt"), "not for children");
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function settle(processes: { get(id: string): { running: boolean } | undefined }, id: string) {
  for (let i = 0; i < 200 && processes.get(id)?.running !== false; i++) await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 600 && processes.get(id)?.running; i++) await new Promise((r) => setTimeout(r, 50));
}

/** Runs one parent prompt in `<home>/work` to its end; the Agent call's result. */
async function delegate(t: Parameters<typeof realPiTestApp>[0], message: string): Promise<any> {
  const { call, processes } = realPiTestApp(t, [...MODULES], home, agentDir(), {
    subagentResolver: (processes, cwd) => subagentResolver({ processes, agentDir: agentDir(), home, log: quiet }, cwd),
  });
  const { sessionId } = await json(call("/api/agent/new", { cwd: join(home, "work"), type: "prompt", message }));
  await settle(processes, sessionId);
  return (await json(call(`/api/sessions/${sessionId}`))).context.messages.find((m: any) => m.role === "toolResult");
}

test("real pi: a `skills:` list puts the named skills' texts into the child's prompt instead of pi's catalog", { skip, timeout: 120_000 }, async (t) => {
  assert.equal((await delegate(t, "delegate skills")).details.status, "completed");
  const system = systemOf(llm.requests.find(childOf("Scholar at work")));
  assert.match(system, /## Skill: tea-notes\nLocation: .*SKILL\.md\nBase directory for relative references: .*tea-notes\n\nBody of tea-notes: steep three minutes\./);
  assert.match(system, /Skill "missing-notes" not found/);
  assert.ok(!system.includes("coffee-notes"), "no catalog of the other skills");
  assert.ok(!system.includes("description: Notes on tea-notes"), "the frontmatter stays out");
});

test("real pi: an `extensions:` list loads only the extensions it names", { skip, timeout: 120_000 }, async (t) => {
  assert.equal((await delegate(t, "delegate extensions")).details.status, "completed");
  assert.deepEqual(toolNames(llm.requests.find(childOf("Steeper at work"))), ["read", "steep"]);
});

test("real pi: `codemode: on` gives the child Code mode; a chat-only profile asking for it is refused", { skip, timeout: 120_000 }, async (t) => {
  assert.equal((await delegate(t, "delegate code")).details.status, "completed");
  assert.ok(toolNames(llm.requests.find(childOf("Coder at work"))).includes("codemode"));
  const refused = await delegate(t, "delegate chat code");
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /Code mode cannot be enabled for a chat-only subagent profile/);
  assert.ok(!llm.requests.some(childOf("Talker at work")));
});

test("real pi: `inherit_context` hands the child the parent's conversation as background", { skip, timeout: 120_000 }, async (t) => {
  assert.equal((await delegate(t, "remember the kettle, then delegate")).details.status, "completed");
  const system = systemOf(llm.requests.find(childOf("Heir at work")));
  assert.match(system, /active conversation context from the parent session/);
  assert.ok(system.includes("remember the kettle, then delegate"));
});

test("real pi: `input_files` reach the child as documents with its task; a file outside the folder is refused", { skip, timeout: 120_000 }, async (t) => {
  assert.equal((await delegate(t, "delegate files")).details.status, "completed");
  const child = llm.requests.find((r: any) => childOf("Coder at work")(r) && firstUser(r).startsWith("read these"));
  assert.equal(firstUser(child), 'read these\n\n<documents>\n<document path="notes.txt">\nKettle notes: descale monthly.\n</document>\n</documents>');
  const refused = await delegate(t, "delegate outside files");
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /outside the session cwd: \.\.\/secret\.txt/);
});
