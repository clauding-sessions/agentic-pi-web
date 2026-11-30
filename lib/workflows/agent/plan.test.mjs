import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// 06-pi-agent.md §4 (plan precedence), §5.2 (subagent policy), §11 (structured output).
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { resolveAgentPlan, schemaFromExample } = await jiti.import("./plan.ts");
const { extractJson, validateJsonSchema, classifyProviderError } = await jiti.import("./output.ts");
const { workflowToolOptions, parseSubagentPolicy, allowedSubagentProfiles } = await jiti.import("./resources.ts");

const profiles = {
  lead: { name: "lead", systemPrompt: "LEAD", tools: ["read", "bash"], loadSkills: false, loadExtensions: false, mcp: "on", model: "p/lead:high", maxTurns: 12, promptMode: "append", enabled: true, color: "#123456" },
  scout: { name: "scout", systemPrompt: "SCOUT", tools: ["read"], loadSkills: false, loadExtensions: false, promptMode: "append", enabled: true },
  writer: { name: "writer", systemPrompt: "WRITER", tools: [], loadSkills: false, loadExtensions: false, promptMode: "replace", enabled: true },
};
const sources = {
  profile: (name) => profiles[name],
  resolveModel: (reference) => {
    const [base, level] = reference.split(":");
    const [provider, modelId] = base.split("/");
    if (!modelId) throw new Error(`Model "${reference}" was not found`);
    return { provider, modelId, ...(level ? { thinkingLevel: level } : {}) };
  },
  subagentsEnabled: () => true,
};
const sub = (type, name, values) => ({ type, name, get: (key, fallback) => (key in values ? values[key] : fallback) });

test("no profile and no resource sub-nodes: Pi Web's session with the tool preset", () => {
  const plan = resolveAgentPlan({ params: { cwd: "/p", tools: "read-only" }, subNodes: [] }, sources);
  assert.equal(plan.resourceSnapshot, undefined);
  assert.deepEqual(plan.toolNames, ["read", "grep", "find", "ls"]);
  assert.equal(plan.maxTurns, 50);
  assert.deepEqual(plan.subagentPolicy, { mode: "none", allowed: [], overrides: {} });
});

test("a profile gives model, thinking, prompt, tools, MCP and turns; sub-nodes and the node win", () => {
  const plan = resolveAgentPlan({ params: { cwd: "/p", agentProfile: "lead" }, subNodes: [] }, sources);
  assert.deepEqual(plan.model, { provider: "p", modelId: "lead", thinkingLevel: "high" });
  assert.deepEqual(plan.resourceSnapshot.appendSystemPrompt, ["LEAD"]);
  assert.deepEqual(plan.resourceSnapshot.tools, ["read", "bash"]);
  assert.equal(plan.resourceSnapshot.mcp, true);
  assert.equal(plan.maxTurns, 12);
  assert.equal(plan.profileName, "lead");
  assert.equal(plan.frozenProfile.systemPrompt, "LEAD");

  const overridden = resolveAgentPlan({
    params: { cwd: "/p", agentProfile: "lead", model: "p/node", systemPromptMode: "append", systemPrompt: "EXTRA", maxTurns: 3 },
    subNodes: [
      sub("pi.model", "Model", { model: "p/sub", thinking: "low" }),
      sub("pi.tools", "Tools", { preset: "readOnly", extensions: "none" }),
      sub("pi.skills", "Skills", { mode: "selected", skills: "a, b" }),
      sub("pi.mcp", "MCP", { servers: "fix", exposure: "codemode" }),
    ],
  }, sources);
  assert.deepEqual(overridden.model, { provider: "p", modelId: "sub", thinkingLevel: "low" });
  assert.deepEqual(overridden.resourceSnapshot.appendSystemPrompt, ["LEAD", "EXTRA"]);
  assert.deepEqual(overridden.resourceSnapshot.tools, ["read", "grep", "find", "ls", "codemode"]);
  assert.deepEqual(overridden.resourceSnapshot.skills, ["a", "b"]);
  assert.deepEqual(overridden.resourceSnapshot.mcpServers, ["fix"]);
  assert.equal(overridden.resourceSnapshot.mcpExposure, "codemode");
  assert.equal(overridden.resourceSnapshot.codemode, true);
  assert.equal(overridden.maxTurns, 3);
  assert.notEqual(overridden.profileHash, resolveAgentPlan({ params: { cwd: "/p", agentProfile: "lead" }, subNodes: [] }, sources).profileHash);
});

test("replace mode and chat-only profiles send an exact system prompt", () => {
  const writer = resolveAgentPlan({ params: { cwd: "/p", agentProfile: "writer" }, subNodes: [] }, sources);
  assert.equal(writer.resourceSnapshot.exactSystemPrompt, "WRITER");
  const replaced = resolveAgentPlan({ params: { cwd: "/p", agentProfile: "scout", systemPromptMode: "replace", systemPrompt: "ONLY THIS" }, subNodes: [] }, sources);
  assert.equal(replaced.resourceSnapshot.exactSystemPrompt, "ONLY THIS");
});

test("subagent policy: connected profiles with overrides, all, none; switched off globally is an error", () => {
  const subNodes = [sub("pi.subagent", "Scout", { profile: "scout", model: "p/fast", maxTurns: 4, isolation: "worktree", runInBackground: "true" })];
  const plan = resolveAgentPlan({ params: { cwd: "/p" }, subNodes }, sources);
  assert.deepEqual(plan.subagentPolicy, { mode: "allowed", allowed: ["scout"], overrides: { scout: { model: "p/fast", maxTurns: 4, isolation: "worktree", runInBackground: true } } });
  assert.equal(resolveAgentPlan({ params: { cwd: "/p", subagents: "all" }, subNodes }, sources).subagentPolicy.mode, "all");
  assert.equal(resolveAgentPlan({ params: { cwd: "/p", subagents: "none" }, subNodes }, sources).subagentPolicy.mode, "none");
  assert.throws(() => resolveAgentPlan({ params: { cwd: "/p" }, subNodes }, { ...sources, subagentsEnabled: () => false }), (error) => error.code === "subagents_disabled");
  assert.throws(() => resolveAgentPlan({ params: { cwd: "/p" }, subNodes: [sub("pi.subagent", "X", { profile: "ghost" })] }, sources), (error) => error.code === "agent_profile_not_found");
  assert.throws(() => resolveAgentPlan({ params: { cwd: "/p", agentProfile: "ghost" }, subNodes: [] }, sources), (error) => error.code === "agent_profile_not_found");
});

test("workflow tools, fallbacks, memory and output parser", () => {
  const plan = resolveAgentPlan({
    params: { cwd: "/p" },
    subNodes: [
      sub("pi.workflowTool", "T", { name: "lookup", description: "Find", workflowId: "w1", inputSchema: "" }),
      sub("pi.model", "M", { model: "p/a", fallbacks: { entries: [{ model: "p/b", on: ["rate_limit"] }] } }),
      sub("pi.memory", "Mem", { type: "window", windowSize: 2 }),
      sub("pi.outputParser", "Out", { schemaType: "fromExample", example: "{\"a\": 1, \"b\": [\"x\"]}", maxCorrections: 9 }),
    ],
  }, { ...sources, workflowInputSchema: () => ({ type: "object", properties: { q: { type: "string" } } }) });
  assert.deepEqual(plan.workflowTools, [{ name: "lookup", description: "Find", workflowId: "w1", inputSchema: { type: "object", properties: { q: { type: "string" } } }, timeoutMs: 300000 }]);
  assert.deepEqual(plan.fallbacks, [{ model: { provider: "p", modelId: "b" }, on: ["rate_limit"] }]);
  assert.deepEqual(plan.memory, { type: "window", windowSize: 2 });
  assert.equal(plan.outputParser.maxCorrections, 5);
  assert.deepEqual(plan.outputParser.schema.required, ["a", "b"]);
  assert.throws(() => resolveAgentPlan({ params: { cwd: "/p" }, subNodes: [sub("pi.workflowTool", "T", { name: "Bad Name", workflowId: "w" })] }, sources), /name must match/);
});

test("structured output: JSON extraction, schema subset, error classes", () => {
  assert.deepEqual(extractJson("text\n```json\n{\"a\":1}\n```").value, { a: 1 });
  assert.deepEqual(extractJson("Sure: {\"a\": 2} done").value, { a: 2 });
  assert.match(extractJson("no json").error, /no JSON|does not parse/);
  const schema = schemaFromExample({ title: "x", count: 1, tags: ["a"] });
  assert.deepEqual(validateJsonSchema({ title: "t", count: 2, tags: ["b"] }, schema), []);
  assert.deepEqual(validateJsonSchema({ title: 3, tags: [1] }, schema), ["$.count: is required", "$.title: must be string", "$.tags[0]: must be string"]);
  assert.deepEqual(validateJsonSchema("b", { enum: ["a"] }), ['$: must be one of "a"']);
  assert.deepEqual(validateJsonSchema({ x: 1 }, { type: "object", additionalProperties: false }), ["$.x: is not allowed"]);
  assert.equal(classifyProviderError("429 Too Many Requests"), "rate_limit");
  assert.equal(classifyProviderError("Overloaded"), "overloaded");
  assert.equal(classifyProviderError("prompt is too long: maximum context length"), "context_overflow");
  assert.equal(classifyProviderError("boom"), "provider_error");
});

test("tool options: subagent tools come back only when allowed", () => {
  const listed = { tools: ["read"], excludeTools: ["Agent", "get_subagent_result", "steer_subagent", "mcp__*"] };
  assert.deepEqual(workflowToolOptions(listed, false), listed);
  assert.deepEqual(workflowToolOptions(listed, true), { tools: ["read", "Agent", "get_subagent_result", "steer_subagent"], excludeTools: ["mcp__*"] });
  assert.deepEqual(workflowToolOptions({ noTools: "builtin", excludeTools: ["Agent", "bash"] }, true), { noTools: "builtin", excludeTools: ["bash"] });
  const policy = parseSubagentPolicy({ mode: "allowed", allowed: ["a"], overrides: { a: { model: " p/m ", maxTurns: 2.7, isolation: "x" } } });
  assert.deepEqual(policy, { mode: "allowed", allowed: ["a"], overrides: { a: { model: "p/m", maxTurns: 2 } } });
  assert.deepEqual(allowedSubagentProfiles([{ name: "a" }, { name: "b" }], policy).map((entry) => entry.name), ["a"]);
});

test("Code mode inherit follows the chat default of the folder; a chat-only profile stays chat-only", () => {
  const withProfiles = (codemodeDefault, extra) => ({ ...sources, profile: (name) => ({ ...profiles[name], ...extra }), codemodeDefault: () => codemodeDefault });
  assert.equal(resolveAgentPlan({ params: { cwd: "/p", agentProfile: "scout" }, subNodes: [] }, withProfiles(true, { codemode: "inherit" })).resourceSnapshot.codemode, true);
  assert.equal(resolveAgentPlan({ params: { cwd: "/p", agentProfile: "scout" }, subNodes: [] }, withProfiles(false, { codemode: "inherit" })).resourceSnapshot.codemode, undefined);
  assert.equal(resolveAgentPlan({ params: { cwd: "/p", agentProfile: "scout" }, subNodes: [] }, withProfiles(true, { codemode: "off" })).resourceSnapshot.codemode, undefined);
  const writer = resolveAgentPlan({ params: { cwd: "/p", agentProfile: "writer" }, subNodes: [] }, withProfiles(true, { codemode: "inherit" }));
  assert.equal(writer.resourceSnapshot.codemode, undefined);
  assert.equal(writer.resourceSnapshot.exactSystemPrompt, "WRITER");
});
