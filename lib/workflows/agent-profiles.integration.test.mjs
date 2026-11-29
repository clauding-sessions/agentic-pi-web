import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createJiti } from "jiti";

// A3.1 / A3.2 (13-testing.md): the core use case. An agent profile from Settings › Agents runs on a
// schedule with its own prompt and model, two subagents with different models, selected skills
// and MCP servers; every value shows in the sessions. Then structured output, fallback models,
// persistent sessions, worktrees and budgets.
const FIXTURE = fileURLToPath(new URL("../__fixtures__/mcp-env-server.mjs", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "pi-web-workflow-profiles-"));
const agentDir = join(root, "agent");
const cwd = join(root, "project");
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(() => rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));

const faux = createFauxCore({ api: "wfp-faux-api", provider: "wfp-faux", models: [{ id: "lead" }, { id: "scout" }, { id: "critic" }, { id: "spare" }] });
globalThis.__wfpFauxCore = faux;
await mkdir(join(agentDir, "extensions"), { recursive: true });
await mkdir(join(agentDir, "agents"), { recursive: true });
await mkdir(join(agentDir, "skills", "house-style"), { recursive: true });
await mkdir(cwd, { recursive: true });
await writeFile(join(agentDir, "extensions", "wfp-faux.ts"), `export default function (pi) {
  const core = globalThis.__wfpFauxCore;
  const model = (id) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 });
  pi.registerProvider("wfp-faux", { baseUrl: "http://127.0.0.1:9", apiKey: "dummy", api: core.api, streamSimple: core.streamSimple,
    models: ["lead", "scout", "critic", "spare"].map(model) });
}
`);
await writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "wfp-faux", defaultModel: "lead", retry: { enabled: false } }));
await writeFile(join(agentDir, "agents", "settings.json"), JSON.stringify({ builtInEnabled: true }));
await writeFile(join(agentDir, "agents", "orchestrator.md"), "---\ndescription: Leads the work\ntools: read\nmcp: on\nskills: house-style\nload_extensions: true\nextensions: wfp-faux\nmodel: wfp-faux/lead\ncolor: \"#3366ff\"\n---\nORCHESTRATOR PROMPT\n");
await writeFile(join(agentDir, "agents", "scout.md"), "---\ndescription: Looks around\ntools: read\nmodel: wfp-faux/spare\n---\nSCOUT PROMPT\n");
await writeFile(join(agentDir, "agents", "critic.md"), "---\ndescription: Reviews\ntools: read\n---\nCRITIC PROMPT\n");
await writeFile(join(agentDir, "skills", "house-style", "SKILL.md"), "---\nname: house-style\ndescription: How we write\n---\nHOUSE STYLE BODY: write short sentences.\n");
const server = (name) => ({ command: process.execPath, args: [FIXTURE], exposure: "direct", env: { FIXTURE_NAME: name } });
await writeFile(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { fix: server("fix"), other: server("other") } }));

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { createWorkflowService } = await jiti.import("./service.ts");
const { getRpcSession } = await jiti.import("../rpc-manager.ts");
const { readWorkflowRunMetadata } = await jiti.import("./agent/meta.ts");

const service = createWorkflowService({ agentDir, assertCwdAllowed: async () => {}, startTriggers: false });
test.after(async () => {
  // Every session still open (subagents, MCP children) ends, or their timers keep the process alive.
  for (const wrapper of [...(globalThis.__piSessions?.values() ?? [])]) await wrapper.shutdown?.().catch(() => undefined);
  await service.close();
});

function connect(edges) {
  const connections = {};
  for (const [from, to, type = "main"] of edges) {
    connections[from] ??= {};
    connections[from][type] ??= [[]];
    connections[from][type][0].push({ node: to, type, index: 0 });
  }
  return connections;
}

const node = (name, type, parameters = {}, position = [0, 0]) => ({ id: name.replace(/\W/g, "_"), name, type, typeVersion: 1, position, parameters });

async function shutdownAll(executionId) {
  for (const run of service.executions.agentRuns(executionId)) await getRpcSession(run.sessionId)?.shutdown();
}

async function sessionEntries(path) {
  return (await readFile(path, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

test("A3.1: a profile on a schedule with two subagents on different models, a selected skill and MCP server", async (t) => {
  const calls = [];
  const step = (respond) => (context, _options, _state, model) => {
    // The transcript carries the prompt and the tool loadout as system messages.
    const system = context.messages.filter((message) => message.role === "system");
    const text = (message) => (typeof message.content === "string" ? message.content : message.content.map((block) => block.text ?? "").join(""));
    const tools = new Set();
    for (const message of system) {
      for (const tool of message.toolsAdded ?? []) tools.add(tool.name);
      for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
    }
    calls.push({ model: model.id, systemPrompt: system.map((message) => [text(message), ...Object.values(message.sections ?? {}).filter(Boolean)].join("\n")).join("\n"), tools: [...tools] });
    return respond(context);
  };
  faux.setResponses([
    step(() => fauxAssistantMessage([fauxToolCall("mcp__fix__env_has", { name: "PATH" })], { stopReason: "toolUse" })),
    step(() => fauxAssistantMessage([fauxToolCall("Agent", { subagent_type: "general-purpose", prompt: "not allowed", description: "nope" })], { stopReason: "toolUse" })),
    step(() => fauxAssistantMessage([fauxToolCall("Agent", { subagent_type: "scout", prompt: "Look around", description: "look" })], { stopReason: "toolUse" })),
    step(() => fauxAssistantMessage([fauxText("SCOUTED")])),
    step(() => fauxAssistantMessage([fauxToolCall("Agent", { subagent_type: "critic", prompt: "Review it", description: "review", model: "wfp-faux/spare" })], { stopReason: "toolUse" })),
    step(() => fauxAssistantMessage([fauxText("CRITIQUED")])),
    step(() => fauxAssistantMessage([fauxText("All done")])),
  ]);
  const workflow = service.store.create({
    name: "Core use case",
    nodes: [
      node("Every morning", "pi.scheduleTrigger", { rules: { rule: [{ interval: "days", triggerAtHour: 7 }] } }),
      node("Lead", "pi.agent", { agentProfile: "orchestrator", cwd, prompt: "Plan the day" }, [200, 0]),
      node("Scout", "pi.subagent", { profile: "scout", model: "wfp-faux/scout" }, [200, 200]),
      node("Critic", "pi.subagent", { profile: "critic", model: "wfp-faux/critic", thinking: "" }, [300, 200]),
      node("Skills", "pi.skills", { mode: "selected", skills: "house-style" }, [400, 200]),
      node("MCP", "pi.mcp", { servers: "fix" }, [500, 200]),
    ],
    connections: connect([["Every morning", "Lead"], ["Scout", "Lead", "ai_subagent"], ["Critic", "Lead", "ai_subagent"], ["Skills", "Lead", "ai_skills"], ["MCP", "Lead", "ai_mcp"]]),
  });
  assert.deepEqual(service.validate(workflow).filter((issue) => issue.severity === "error"), []);
  const { executionId, done } = service.run({ workflow, mode: "trigger", triggerNode: "Every morning", triggerItems: [{ json: { timestamp: "2026-11-30T07:00:00Z" } }] });
  t.after(() => shutdownAll(executionId));
  const summary = await done;
  assert.equal(summary.status, "success", summary.errorMessage);

  const output = service.executions.getData(executionId).runData.Lead[0].data.main[0][0].json;
  assert.equal(output.text, "All done");
  assert.equal(output.agentProfile, "orchestrator");
  assert.deepEqual(output.model, { provider: "wfp-faux", modelId: "lead", thinkingLevel: output.model.thinkingLevel });
  assert.deepEqual(output.subagents.map((entry) => entry.profile).sort(), ["critic", "scout"]);

  // Models: the profile's for the lead; the node's per subagent, over the profile and the call.
  assert.deepEqual(calls.map((call) => call.model), ["lead", "lead", "lead", "scout", "lead", "critic", "lead"]);
  // The profile's prompt and the selected skill's body; MCP: only the selected server; subagent tools.
  const lead = calls[0];
  assert.match(lead.systemPrompt, /ORCHESTRATOR PROMPT/);
  assert.match(lead.systemPrompt, /HOUSE STYLE BODY/);
  assert.ok(lead.tools.includes("mcp__fix__env_has"), lead.tools.join(","));
  assert.ok(!lead.tools.some((name) => name.startsWith("mcp__other__")), lead.tools.join(","));
  assert.ok(lead.tools.includes("Agent"));
  assert.ok(!lead.tools.includes("bash"));
  assert.match(calls[3].systemPrompt, /SCOUT PROMPT/);
  assert.match(calls[5].systemPrompt, /CRITIC PROMPT/);

  // The session file: the workflow-run entry with the snapshot and the policy, the refusal of a
  // profile the node does not allow, the MCP call.
  const agentRun = service.executions.agentRuns(executionId)[0];
  const entries = await sessionEntries(agentRun.sessionPath);
  const meta = readWorkflowRunMetadata(entries);
  assert.equal(meta.agentProfile, "orchestrator");
  assert.deepEqual(meta.subagentPolicy.allowed.sort(), ["critic", "scout"]);
  assert.equal(meta.subagentPolicy.overrides.scout.model, "wfp-faux/scout");
  assert.deepEqual(meta.resourceSnapshot.mcpServers, ["fix"]);
  assert.deepEqual(meta.resourceSnapshot.skills, ["house-style"]);
  const toolResults = entries.filter((entry) => entry.type === "message" && entry.message.role === "toolResult").map((entry) => entry.message);
  // A read-only profile runs only MCP tools marked readOnlyHint (the subagent policy, 06 §5.1).
  const mcpResult = toolResults.find((message) => message.toolName === "mcp__fix__env_has");
  assert.equal(mcpResult.isError, false, JSON.stringify(mcpResult));
  assert.match(JSON.stringify(toolResults.find((message) => message.toolName === "Agent")), /subagent_profile_not_allowed/);
  // The children ran on their node's model, recorded in their own files.
  for (const [profile, model] of [["scout", "scout"], ["critic", "critic"]]) {
    const child = output.subagents.find((entry) => entry.profile === profile);
    const { resolveSessionPath } = await jiti.import("../session-reader.ts");
    const childEntries = await sessionEntries(await resolveSessionPath(child.sessionId));
    const assistant = childEntries.find((entry) => entry.type === "message" && entry.message.role === "assistant");
    assert.equal(assistant.message.model, model);
  }
  // The profile as it ran is frozen with the execution (06 §2).
  assert.equal(service.executions.getData(executionId).resolvedProfiles.Lead.name, "orchestrator");
});

test("A3.2: structured output is validated and corrected in the same session", async (t) => {
  faux.setResponses([
    fauxAssistantMessage([fauxText("Here:\n```json\n{\"title\": 3}\n```")]),
    fauxAssistantMessage([fauxText("```json\n{\"title\": \"Fixed\", \"tags\": [\"a\"]}\n```")]),
  ]);
  const workflow = service.store.create({
    name: "Structured",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Agent", "pi.agent", { cwd, prompt: "Summarise" }, [200, 0]),
      node("Parser", "pi.outputParser", { schemaType: "fromExample", example: "{\"title\": \"x\", \"tags\": [\"y\"]}", maxCorrections: 1 }, [200, 200]),
    ],
    connections: connect([["Start", "Agent"], ["Parser", "Agent", "ai_outputParser"]]),
  });
  const { executionId, done } = service.run({ workflow, mode: "manual" });
  t.after(() => shutdownAll(executionId));
  const summary = await done;
  assert.equal(summary.status, "success", summary.errorMessage);
  const output = service.executions.getData(executionId).runData.Agent[0].data.main[0][0].json;
  assert.deepEqual(output.structured, { title: "Fixed", tags: ["a"] });
  const entries = await sessionEntries(output.sessionPath);
  const prompts = entries.filter((entry) => entry.type === "message" && entry.message.role === "user").map((entry) => JSON.stringify(entry.message.content));
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /JSON Schema/);
  assert.match(prompts[1], /does not match/);
});

test("A3.2: a provider error switches to the fallback model and repeats the prompt", async (t) => {
  const models = [];
  const record = (message) => (_context, _options, _state, model) => {
    models.push(model.id);
    return message;
  };
  faux.setResponses([
    record(fauxAssistantMessage([], { stopReason: "error", errorMessage: "429 rate limit exceeded" })),
    record(fauxAssistantMessage([fauxText("from the fallback")])),
  ]);
  const workflow = service.store.create({
    name: "Fallback",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Agent", "pi.agent", { cwd, prompt: "Go" }, [200, 0]),
      node("Model", "pi.model", { model: "wfp-faux/lead", fallbacks: { entries: [{ model: "wfp-faux/spare", on: ["rate_limit"] }] } }, [200, 200]),
    ],
    connections: connect([["Start", "Agent"], ["Model", "Agent", "ai_model"]]),
  });
  const { executionId, done } = service.run({ workflow, mode: "manual" });
  t.after(() => shutdownAll(executionId));
  const summary = await done;
  assert.equal(summary.status, "success", summary.errorMessage);
  const output = service.executions.getData(executionId).runData.Agent[0].data.main[0][0].json;
  assert.equal(output.text, "from the fallback");
  assert.deepEqual(output.usedFallback, { provider: "wfp-faux", modelId: "spare" });
  assert.equal(models[models.length - 1], "spare");
});

test("A3.2: a persistent session continues per memory key and starts anew when the configuration changes", async (t) => {
  faux.setResponses([fauxAssistantMessage([fauxText("one")]), fauxAssistantMessage([fauxText("two")]), fauxAssistantMessage([fauxText("three")])]);
  const build = (tools) => service.store.create({
    name: "Persistent",
    nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.agent", { cwd, prompt: "Next", sessionMode: "persistent", memoryKey: "customer-1", tools }, [200, 0])],
    connections: connect([["Start", "Agent"]]),
  });
  const workflow = build("read-only");
  const first = service.run({ workflow, mode: "manual" });
  assert.equal((await first.done).status, "success");
  t.after(() => shutdownAll(first.executionId));
  const second = service.run({ workflow, mode: "manual" });
  assert.equal((await second.done).status, "success");
  t.after(() => shutdownAll(second.executionId));
  const a = service.executions.getData(first.executionId).runData.Agent[0].data.main[0][0].json;
  const b = service.executions.getData(second.executionId).runData.Agent[0].data.main[0][0].json;
  assert.equal(a.sessionId, b.sessionId);
  const prompts = (await sessionEntries(b.sessionPath)).filter((entry) => entry.type === "message" && entry.message.role === "user");
  assert.equal(prompts.length, 2);
  // Same workflow id, other tools: a new session.
  const changed = { ...service.store.get(workflow.id) };
  changed.nodes = changed.nodes.map((entry) => (entry.name === "Agent" ? { ...entry, parameters: { ...entry.parameters, tools: "default" } } : entry));
  const third = service.run({ workflow: changed, mode: "manual" });
  assert.equal((await third.done).status, "success");
  t.after(() => shutdownAll(third.executionId));
  const c = service.executions.getData(third.executionId).runData.Agent[0].data.main[0][0].json;
  assert.notEqual(c.sessionId, a.sessionId);
});

test("A3.2: a worktree per run is created in a git project and removed after success", async (t) => {
  const repo = join(root, "repo");
  await mkdir(repo, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@x", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@x" } });
  git("init", "-q", "-b", "main");
  await writeFile(join(repo, "a.txt"), "a");
  git("add", ".");
  git("commit", "-qm", "init");
  let seenCwd;
  faux.setResponses([(context) => {
    seenCwd = JSON.stringify(context.messages.filter((message) => message.role === "system"));
    return fauxAssistantMessage([fauxText("worked")]);
  }]);
  const workflow = service.store.create({
    name: "Isolated",
    nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.agent", { cwd: repo, prompt: "Edit", isolation: "worktree", worktreeCleanup: "onSuccess" }, [200, 0])],
    connections: connect([["Start", "Agent"]]),
  });
  const { executionId, done } = service.run({ workflow, mode: "manual" });
  t.after(() => shutdownAll(executionId));
  assert.equal((await done).status, "success");
  const output = service.executions.getData(executionId).runData.Agent[0].data.main[0][0].json;
  assert.match(output.worktreeBranch, /^pi-workflow\/isolated\//);
  assert.equal(output.worktreeRemoved, true);
  assert.equal(existsSync(output.worktreePath), false);
  const meta = readWorkflowRunMetadata(await sessionEntries(output.sessionPath));
  assert.equal(meta.worktreePath, output.worktreePath);
  // The agent worked in the worktree, not in the repository.
  assert.ok(seenCwd.includes(output.worktreePath.split("/").pop()), "the session ran outside the worktree");
});

test("A3.2: the node budget counts and stops the run", async (t) => {
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("read", { path: "missing.txt" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("never")]),
  ]);
  const workflow = service.store.create({
    name: "Budget",
    nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.agent", { cwd, prompt: "Spend", limits: { maxTokens: 1 } }, [200, 0])],
    connections: connect([["Start", "Agent"]]),
  });
  const { executionId, done } = service.run({ workflow, mode: "manual" });
  t.after(() => shutdownAll(executionId));
  const summary = await done;
  assert.equal(summary.status, "error");
  assert.equal(service.executions.getData(executionId).runData.Agent[0].error.code, "budget_exceeded");
});

test("A3.2: a sub-workflow is a tool of the agent; its output is the tool result", async (t) => {
  const child = service.store.create({
    name: "Weather",
    nodes: [
      node("Called", "pi.executeWorkflowTrigger", { inputSource: "fields", fields: { values: [{ name: "city", type: "string" }] } }),
      node("Answer", "core.set", { mode: "manual", assignments: { assignments: [{ id: "1", name: "weather", value: "=sunny in {{ $json.city }}", type: "string" }] } }, [200, 0]),
    ],
    connections: connect([["Called", "Answer"]]),
  });
  let toolSeen;
  faux.setResponses([
    (context) => {
      toolSeen = context.messages.filter((message) => message.role === "system").flatMap((message) => message.toolsAdded ?? []).find((tool) => tool.name === "get_weather");
      return fauxAssistantMessage([fauxToolCall("get_weather", { city: "Berlin" })], { stopReason: "toolUse" });
    },
    fauxAssistantMessage([fauxText("It is sunny")]),
  ]);
  const workflow = service.store.create({
    name: "Tool user",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Agent", "pi.agent", { cwd, prompt: "Weather?" }, [200, 0]),
      node("Weather tool", "pi.workflowTool", { name: "get_weather", description: "Weather of a city", workflowId: child.id }, [200, 200]),
    ],
    connections: connect([["Start", "Agent"], ["Weather tool", "Agent", "ai_tool"]]),
  });
  const { executionId, done } = service.run({ workflow, mode: "manual" });
  t.after(() => shutdownAll(executionId));
  const summary = await done;
  assert.equal(summary.status, "success", summary.errorMessage);
  assert.ok(toolSeen, "get_weather was not offered");
  assert.deepEqual(toolSeen.parameters?.properties?.city, { type: "string" });
  const output = service.executions.getData(executionId).runData.Agent[0].data.main[0][0].json;
  const result = (await sessionEntries(output.sessionPath)).find((entry) => entry.type === "message" && entry.message.role === "toolResult");
  assert.match(JSON.stringify(result.message.content), /sunny in Berlin/);
  const called = service.executions.list({ workflowId: child.id }).items[0];
  assert.equal(called.mode, "integrated");
});

test("A3.2: forkTemplate starts from a copy of a template session; window memory adds earlier answers", async (t) => {
  faux.setResponses([fauxAssistantMessage([fauxText("TEMPLATE ANSWER")])]);
  const template = service.store.create({
    name: "Template",
    nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.agent", { cwd, prompt: "Remember the codeword BLUE" }, [200, 0])],
    connections: connect([["Start", "Agent"]]),
  });
  const first = service.run({ workflow: template, mode: "manual" });
  assert.equal((await first.done).status, "success");
  t.after(() => shutdownAll(first.executionId));
  const templateSession = service.executions.getData(first.executionId).runData.Agent[0].data.main[0][0].json.sessionId;

  let seen = "";
  faux.setResponses([
    (context) => {
      seen = JSON.stringify(context.messages);
      return fauxAssistantMessage([fauxText("forked")]);
    },
  ]);
  const forked = service.store.create({
    name: "Forked",
    nodes: [node("Start", "pi.manualTrigger"), node("Agent", "pi.agent", { cwd, prompt: "Which codeword?", sessionMode: "forkTemplate", templateSessionId: templateSession }, [200, 0])],
    connections: connect([["Start", "Agent"]]),
  });
  const second = service.run({ workflow: forked, mode: "manual" });
  const summary = await second.done;
  t.after(() => shutdownAll(second.executionId));
  assert.equal(summary.status, "success", summary.errorMessage);
  assert.match(seen, /Remember the codeword BLUE/);
  const output = service.executions.getData(second.executionId).runData.Agent[0].data.main[0][0].json;
  assert.notEqual(output.sessionId, templateSession);
  const entries = await sessionEntries(output.sessionPath);
  assert.equal(entries[1].customType, "pi-web:workflow-run");
  assert.equal(readWorkflowRunMetadata(entries).workflowName, "Forked");

  // Window memory: the second run sees the first run's answer.
  let prompt = "";
  faux.setResponses([
    fauxAssistantMessage([fauxText("FIRST ANSWER")]),
    (context) => {
      prompt = JSON.stringify(context.messages.filter((message) => message.role === "user"));
      return fauxAssistantMessage([fauxText("second")]);
    },
  ]);
  const memory = service.store.create({
    name: "Memory",
    nodes: [
      node("Start", "pi.manualTrigger"),
      node("Agent", "pi.agent", { cwd, prompt: "Continue" }, [200, 0]),
      node("Memory", "pi.memory", { type: "window", windowSize: 3 }, [200, 200]),
    ],
    connections: connect([["Start", "Agent"], ["Memory", "Agent", "ai_memory"]]),
  });
  for (let run = 0; run < 2; run += 1) {
    const execution = service.run({ workflow: memory, mode: "manual" });
    assert.equal((await execution.done).status, "success");
    t.after(() => shutdownAll(execution.executionId));
  }
  assert.match(prompt, /earlier-answer/);
  assert.match(prompt, /FIRST ANSWER/);
});
