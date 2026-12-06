/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers and model requests by path */
// Pi Web's A3.1 and the rest of A3.2 (lib/workflows/agent-profiles.integration.test.mjs)
// against the real system pi (T9.3/10): an agent profile with two subagents on
// models of their nodes, a skill and an MCP server chosen by name; a session
// forked from a template session; window memory. The mock provider answers by
// the prompt that leads each session.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ChosenFolders } from "@pi2web/files";
import { subagentResolver } from "@pi2web/module-subagents";
import { startMockLlm, writeMockAgentDir, type MockLlm } from "@pi2web/pi-rpc/testing";
import { realPiTestApp, skipWithoutPi as skip } from "@pi2web/server/testing";
import { MODULES } from "./modules.ts";
import { connect, entriesOf, firstUser, node, outputOf, runWorkflow, systemOf, toolNames, toolResults, userTexts } from "./workflow-agent.test-support.ts";

const ECHO = fileURLToPath(new URL("../modules/settings/src/mcp-echo-server.test-support.ts", import.meta.url));
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
let llm: MockLlm;
let home: string;
let project: string;
const agentDir = () => join(home, "agent");

/** The orchestrator's steps, by the tool results it has seen. */
const LEAD = [
  { toolCalls: [{ name: "mcp__fix__echo", arguments: { text: "PING" } }] },
  { toolCalls: [{ name: "Agent", arguments: { subagent_type: "general-purpose", prompt: "not allowed", description: "nope" } }] },
  { toolCalls: [{ name: "Agent", arguments: { subagent_type: "scout", prompt: "Look around", description: "look" } }] },
  { toolCalls: [{ name: "Agent", arguments: { subagent_type: "critic", prompt: "Review it", description: "review", model: "mock/mock-spare" } }] },
  ["All done"],
];

before(async () => {
  if (skip) return;
  llm = await startMockLlm({
    reply: (request: any) => {
      const system = systemOf(request);
      if (system.includes("SCOUT PROMPT")) return ["SCOUTED"];
      if (system.includes("CRITIC PROMPT")) return ["CRITIQUED"];
      if (system.includes("ORCHESTRATOR PROMPT")) return LEAD[toolResults(request)] ?? ["?"];
      if (firstUser(request).includes("Remember the codeword")) return ["TEMPLATE ANSWER"];
      if (firstUser(request).includes("[memory]")) return [userTexts(request).join("\n").includes("FIRST ANSWER") ? "second" : "FIRST ANSWER"];
      return ["forked"];
    },
  });
  home = realpathSync(mkdtempSync(join(tmpdir(), "p2w-workflow-a3-profile-")));
  project = join(home, "project");
  mkdirSync(project);
  writeMockAgentDir(agentDir(), llm.baseUrl);
  const models = JSON.parse(readFileSync(join(agentDir(), "models.json"), "utf8"));
  for (const id of ["mock-scout", "mock-critic", "mock-spare"]) models.providers.mock.models.push({ id, contextWindow: 100_000, maxTokens: 1_000 });
  writeFileSync(join(agentDir(), "models.json"), JSON.stringify(models));
  const agents = join(agentDir(), "agents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  const profile = (name: string, front: string, body: string) => writeFileSync(join(agents, `${name}.md`), `---\nname: ${name}\ndescription: ${name}\n${front}---\n${body}\n`);
  profile("orchestrator", "tools: read\nmcp: on\nskills: house-style\nmodel: mock/mock-1\n", "ORCHESTRATOR PROMPT");
  profile("scout", "tools: read\nmodel: mock/mock-spare\n", "SCOUT PROMPT");
  profile("critic", "tools: read\n", "CRITIC PROMPT");
  mkdirSync(join(agentDir(), "skills", "house-style"), { recursive: true });
  writeFileSync(join(agentDir(), "skills", "house-style", "SKILL.md"), "---\nname: house-style\ndescription: How we write\n---\nHOUSE STYLE BODY: write short sentences.\n");
  // Directly exposed, so the model is offered its tools without tool_search first.
  const server = { command: process.execPath, args: [ECHO], exposure: "direct" };
  writeFileSync(join(agentDir(), "mcp.json"), JSON.stringify({ mcpServers: { fix: server, other: server } }));
  await ChosenFolders.at(join(home, ".p2w-state")).add(project);
});
after(async () => {
  if (skip) return;
  await llm.close();
  rmSync(home, { recursive: true, force: true });
});

const app = (t: Parameters<typeof realPiTestApp>[0]) => realPiTestApp(t, [...MODULES], home, agentDir(), {
  subagentResolver: (processes, cwd) => subagentResolver({ processes, agentDir: agentDir(), home, log: quiet }, cwd),
});

test("A3.1: a profile with two subagents on their nodes' models, a skill and an MCP server chosen by name", { skip, timeout: 180_000 }, async (t) => {
  const { call } = app(t);
  const done = await runWorkflow(call, {
    name: "Core use case",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Lead", "pi.agent", { agentProfile: "orchestrator", cwd: project, prompt: "Plan the day" }, [200, 0]),
      node("Scout", "pi.subagent", { profile: "scout", model: "mock/mock-scout" }, [200, 200]),
      node("Critic", "pi.subagent", { profile: "critic", model: "mock/mock-critic" }, [300, 200]),
      node("Skills", "pi.skills", { mode: "selected", skills: "house-style" }, [400, 200]),
      node("MCP", "pi.mcp", { servers: "fix" }, [500, 200]),
    ],
    connections: connect([["Start", "Lead"], ["Scout", "Lead", "ai_subagent"], ["Critic", "Lead", "ai_subagent"], ["Skills", "Lead", "ai_skills"], ["MCP", "Lead", "ai_mcp"]]),
  });
  assert.equal(done.execution.status, "success", JSON.stringify(done.runData?.Lead?.[0]?.error));
  const output = outputOf(done, "Lead");
  assert.equal(output.text, "All done");
  assert.equal(output.agentProfile, "orchestrator");
  assert.deepEqual(output.subagents.map((entry: any) => entry.profile).sort(), ["critic", "scout"]);

  // The lead: the profile's prompt and model, the chosen skill's text, only the chosen server's tools.
  const lead = llm.requests.filter((r: any) => systemOf(r).includes("ORCHESTRATOR PROMPT"));
  assert.ok(lead.every((r: any) => r.model === "mock-1"));
  assert.match(systemOf(lead[0]), /HOUSE STYLE BODY/);
  const tools = toolNames(lead[0]);
  assert.ok(tools.includes("Agent") && !tools.includes("bash"), tools.join(","));
  assert.ok(!tools.some((name) => name.startsWith("mcp__other__")), tools.join(","));
  // Each child on its node's model, over the profile's and the call's.
  assert.deepEqual([...new Set(llm.requests.filter((r: any) => systemOf(r).includes("SCOUT PROMPT")).map((r: any) => r.model))], ["mock-scout"]);
  assert.deepEqual([...new Set(llm.requests.filter((r: any) => systemOf(r).includes("CRITIC PROMPT")).map((r: any) => r.model))], ["mock-critic"]);

  // The session file: the snapshot and the policy, the MCP call answered, the refusal of a profile the node does not allow.
  const entries = entriesOf(output.sessionPath);
  const meta = entries[1].data;
  assert.equal(meta.agentProfile, "orchestrator");
  assert.deepEqual([...meta.subagentPolicy.allowed].sort(), ["critic", "scout"]);
  assert.equal(meta.subagentPolicy.overrides.scout.model, "mock/mock-scout");
  assert.deepEqual(meta.resourceSnapshot.mcpServers, ["fix"]);
  assert.deepEqual(meta.resourceSnapshot.skills, ["house-style"]);
  const results = entries.filter((entry) => entry.type === "message" && entry.message.role === "toolResult").map((entry) => entry.message);
  const echo = results.find((message) => message.toolName === "mcp__fix__echo");
  assert.ok(echo && !echo.isError && JSON.stringify(echo.content).includes("PING"), JSON.stringify(echo));
  assert.match(JSON.stringify(results.find((message) => message.toolName === "Agent")), /Unknown subagent type: general-purpose. Available types: critic, scout/);
});

test("A3.2: forkTemplate starts from a copy of a template session; window memory adds earlier answers", { skip, timeout: 180_000 }, async (t) => {
  const { call } = app(t);
  const template = await runWorkflow(call, {
    name: "Template",
    nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.agent", { cwd: project, prompt: "Remember the codeword BLUE", model: "mock/mock-1" }, [200, 0])],
    connections: connect([["Start", "Agent"]]),
  });
  const templateSession = outputOf(template, "Agent").sessionId;
  const forked = await runWorkflow(call, {
    name: "Forked",
    nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.agent", { cwd: project, prompt: "Which codeword?", model: "mock/mock-1", sessionMode: "forkTemplate", templateSessionId: templateSession }, [200, 0])],
    connections: connect([["Start", "Agent"]]),
  });
  assert.equal(forked.execution.status, "success", JSON.stringify(forked.runData?.Agent?.[0]?.error));
  const request = llm.requests.find((r: any) => userTexts(r).some((text) => text.includes("Which codeword?")));
  assert.ok(userTexts(request).some((text) => text.includes("Remember the codeword BLUE")), "the fork carries the template's conversation");
  const output = outputOf(forked, "Agent");
  assert.notEqual(output.sessionId, templateSession);
  const entries = entriesOf(output.sessionPath);
  assert.equal(entries[1].customType, "pi-web:workflow-run");
  assert.equal(entries[1].data.workflowName, "Forked");

  // Window memory: the second run sees the first run's answer.
  const memory = {
    name: "Memory",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Agent", "pi.agent", { cwd: project, prompt: "[memory] Continue", model: "mock/mock-1" }, [200, 0]),
      node("Memory", "pi.memory", { type: "window", windowSize: 3 }, [200, 200]),
    ],
    connections: connect([["Start", "Agent"], ["Memory", "Agent", "ai_memory"]]),
  };
  const first = await runWorkflow(call, memory);
  assert.equal(outputOf(first, "Agent").text, "FIRST ANSWER");
  const second = await runWorkflow(call, memory, first.workflowId);
  assert.equal(outputOf(second, "Agent").text, "second", "the second run saw the first answer");
});
