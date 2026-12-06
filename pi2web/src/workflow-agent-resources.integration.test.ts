/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// A workflow agent's resources against the real system pi (T9.3/3, from Pi
// Web's A3.1 resource checks): its Tools sub-node loads one extension by name
// and admits only the tool an `ext:` selector grants, its Skills sub-node puts
// the named skill's text into the prompt instead of pi's catalog, and a
// `codemode` tool gives it Code mode.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { subagentResolver } from "@pi2web/module-subagents";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";

let llm: MockLlm;
let home: string;
let project: string;
const agentDir = () => join(home, "agent");
const quiet = { info() {}, warn() {}, error() {}, debug() {} };

const textOf = (content: any): string => (typeof content === "string" ? content : (content ?? []).map((p: any) => p.text ?? "").join(""));
const systemOf = (request: any): string => textOf(request.messages?.find((m: any) => m.role === "system" || m.role === "developer")?.content) + textOf(request.system);
const firstUser = (request: any): string => textOf(request.messages?.find((m: any) => m.role === "user")?.content);
const toolNames = (request: any): string[] => (request.tools ?? []).map((tool: any) => tool.function?.name ?? tool.name).sort();

before(async () => {
  if (skip) return;
  llm = await startMockLlm({ delayMs: 0, reply: () => ["Done"] });
  home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-workflow-resources-")));
  project = join(home, "project");
  mkdirSync(project);
  writeMockAgentDir(agentDir(), llm.baseUrl);
  for (const skill of ["tea-notes", "coffee-notes"]) {
    mkdirSync(join(agentDir(), "skills", skill), { recursive: true });
    writeFileSync(join(agentDir(), "skills", skill, "SKILL.md"), `---\nname: ${skill}\ndescription: Notes on ${skill}\n---\nBody of ${skill}: steep three minutes.\n`);
  }
  mkdirSync(join(agentDir(), "extensions"));
  const tool = (name: string) => `pi.registerTool({ name: "${name}", label: "${name}", description: "${name}", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [{ type: "text", text: "ok" }] }) });`;
  writeFileSync(join(agentDir(), "extensions", "kettle.ts"), `export default function (pi) {\n  ${tool("boil")}\n}\n`);
  writeFileSync(join(agentDir(), "extensions", "teapot.ts"), `export default function (pi) {\n  ${tool("steep")}\n  ${tool("pour")}\n}\n`);
  await ChosenFolders.at(join(home, ".p2w-state")).add(project);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const json = async (res: Response | Promise<Response>): Promise<any> => (await res).json();

async function runToEnd(t: Parameters<typeof realPiTestApp>[0], prompt: string, subNodes: { name: string; type: string; connection: string; parameters: Record<string, unknown> }[]) {
  const { call } = realPiTestApp(t, [...MODULES], home, agentDir(), {
    subagentResolver: (processes, cwd) => subagentResolver({ processes, agentDir: agentDir(), home, log: quiet }, cwd),
  });
  const workflow = {
    name: "Resources",
    nodes: [
      { id: "1", name: "Start", type: "pi.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
      { id: "2", name: "Agent", type: "pi.agent", typeVersion: 1, position: [200, 0], parameters: { cwd: project, prompt, model: "mock/mock-1" } },
      ...subNodes.map((node, index) => ({ id: `s${index}`, name: node.name, type: node.type, typeVersion: 1, position: [200 + 100 * index, 200], parameters: node.parameters })),
    ],
    connections: {
      Start: { main: [[{ node: "Agent", type: "main", index: 0 }]] },
      ...Object.fromEntries(subNodes.map((node) => [node.name, { [node.connection]: [[{ node: "Agent", type: node.connection, index: 0 }]] }])),
    },
  };
  const created = await json(call("/api/workflows", { workflow }));
  assert.ok(created.workflow?.id, JSON.stringify(created));
  const { executionId } = await json(call(`/api/workflows/${created.workflow.id}/run`, {}));
  for (let i = 0; i < 1200; i++) {
    const answer = await json(call(`/api/workflows/executions/${executionId}?includeData=1`));
    if (["success", "error", "canceled", "crashed"].includes(answer.execution?.status)) return answer;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the execution did not end");
}

test("real pi: one extension by name, only the tool an `ext:` selector grants, one skill by name", { skip, timeout: 120_000 }, async (t) => {
  const done = await runToEnd(t, "brew some tea", [
    { name: "Tools", type: "pi.tools", connection: "ai_tools", parameters: { preset: "readOnly", extensions: "selected", extensionNames: "teapot", allExtensionTools: false, extensionTools: "ext:teapot/steep" } },
    { name: "Skills", type: "pi.skills", connection: "ai_skills", parameters: { mode: "selected", skills: "tea-notes" } },
  ]);
  assert.equal(done.execution.status, "success", JSON.stringify(done.runData?.Agent?.[0]?.error));
  const request = llm.requests.find((r: any) => firstUser(r).includes("brew some tea"));
  assert.ok(request, "the agent asked the model");
  const tools = toolNames(request);
  assert.ok(tools.includes("steep"), tools.join(","));
  for (const name of ["pour", "boil", "bash", "edit", "write"]) assert.ok(!tools.includes(name), `${name} is not admitted: ${tools.join(",")}`);
  for (const name of ["read", "grep", "find", "ls"]) assert.ok(tools.includes(name), `${name} stays`);
  assert.match(systemOf(request), /Body of tea-notes/);
  assert.doesNotMatch(systemOf(request), /coffee-notes/);
});

test("real pi: a `codemode` tool gives the workflow agent Code mode", { skip, timeout: 120_000 }, async (t) => {
  const done = await runToEnd(t, "write code", [
    { name: "Tools", type: "pi.tools", connection: "ai_tools", parameters: { preset: "custom", tools: "read, codemode", extensions: "none" } },
  ]);
  assert.equal(done.execution.status, "success", JSON.stringify(done.runData?.Agent?.[0]?.error));
  const request = llm.requests.find((r: any) => firstUser(r).includes("write code"));
  assert.ok(toolNames(request).includes("codemode"), toolNames(request).join(","));
});
