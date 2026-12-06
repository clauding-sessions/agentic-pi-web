// How a workflow agent's or builder's entry becomes pi's options (workflow-session.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { BUILDER_TOOL_NAMES, MCP_SERVERS_ENV, builderLaunch, parseSubagentPolicy, parseWorkflowBuilder, parseWorkflowRun, workflowRunLaunch } from "./workflow-session.ts";
import { BUILDER_SKILL } from "./workflow-builder-skill.ts";

const snapshot = (extra: Record<string, unknown> = {}) => ({ version: 1, appendSystemPrompt: ["Review."], tools: ["read", "grep"], loadSkills: false, loadExtensions: false, ...extra });
const run = (extra: Record<string, unknown> = {}) => ({ version: 1, workflowId: "wf1", executionId: "e1", nodeName: "Agent", ...extra });
const launch = (data: unknown) => workflowRunLaunch(parseWorkflowRun(data) ?? assert.fail("no launch"));

test("a node with a snapshot runs its built-ins and sub-workflow tools; subagents only when the node allows them", () => {
  const tool = { name: "lookup_user", description: "Finds a user", workflowId: "wf2", inputSchema: { type: "object" }, timeoutMs: 1000 };
  const none = launch(run({ resourceSnapshot: snapshot(), subagentPolicy: { mode: "none" }, workflowTools: [tool] }));
  assert.deepEqual(none.args, ["--tools", "read,grep,lookup_user", "--no-skills", "--no-extensions", "--no-mcp", "--exclude-tools", "Agent,get_subagent_result,steer_subagent"]);
  assert.deepEqual(none.appendSystemPrompt, ["Review."]);
  const all = launch(run({ resourceSnapshot: snapshot() }));
  assert.deepEqual(all.args.slice(0, 2), ["--tools", "read,grep,Agent,get_subagent_result,steer_subagent"]);
  assert.ok(!all.args.includes("--exclude-tools"));
});

test("chosen MCP servers: pi runs with --no-mcp and the bridge connects only them; a choice that does not read is no MCP, never every server", () => {
  const chosen = launch(run({ resourceSnapshot: snapshot({ mcp: true, mcpServers: ["git-hub", "docs"] }), subagentPolicy: { mode: "none" } }));
  assert.deepEqual(chosen.args.slice(0, 2), ["--tools", "read,grep,tool_search,mcp__git_hub__*,mcp__docs__*"]);
  assert.ok(chosen.args.includes("--no-mcp"), "pi's own MCP connects nothing");
  assert.ok(!chosen.args.includes("builtin:mcp"));
  assert.deepEqual(chosen.env, { [MCP_SERVERS_ENV]: JSON.stringify(["git-hub", "docs"]) });
  const bad = launch(run({ resourceSnapshot: snapshot({ mcp: true, mcpServers: ["../x y"] }) }));
  assert.ok(bad.args.includes("--no-mcp"));
  assert.equal(bad.env, undefined);
  // No choice: every server, through pi's built-in MCP, loaded explicitly without extensions.
  const onlyMcp = launch(run({ resourceSnapshot: snapshot({ tools: [], mcp: true }), subagentPolicy: { mode: "none" } }));
  assert.deepEqual(onlyMcp.args.slice(0, 2), ["--tools", "tool_search,mcp__*"]);
  assert.ok(!onlyMcp.args.includes("--no-mcp"));
  assert.deepEqual(onlyMcp.args.slice(3, 8), ["--no-extensions", "-e", "builtin:tool-search", "-e", "builtin:mcp"]);
  // Turned off in the settings: not loaded against them.
  const off = workflowRunLaunch(parseWorkflowRun(run({ resourceSnapshot: snapshot({ mcp: true }) })) ?? assert.fail(), { mcp: false, toolSearch: true });
  assert.ok(off.args.includes("--no-mcp") && !off.args.includes("builtin:mcp"));
});

test("without a snapshot pi's own resources run; a damaged snapshot or entry gives no launch", () => {
  assert.deepEqual(launch(run()).args, []);
  assert.deepEqual(launch(run({ subagentPolicy: { mode: "none" } })).args, ["--exclude-tools", "Agent,get_subagent_result,steer_subagent"]);
  assert.equal(parseWorkflowRun(run({ resourceSnapshot: snapshot({ tools: "all" }) })), undefined);
  assert.equal(parseWorkflowRun(run({ resourceSnapshot: snapshot({ mcpServers: "docs" }) })), undefined);
  assert.equal(parseWorkflowRun({ version: 2, workflowId: "x" }), undefined);
});

test("sub-workflow tools that would shadow a built-in or the bridge's, or do not read, are left out", () => {
  const tools = parseWorkflowRun(run({ workflowTools: [
    { name: "bash", workflowId: "a" }, { name: "Agent", workflowId: "a" }, { name: "workflow_get", workflowId: "a" },
    { name: "bad name", workflowId: "a" }, { name: "ok", workflowId: "../x" }, { name: "fine", workflowId: "w", timeoutMs: -1 }, { name: "fine", workflowId: "w2" },
  ] }))?.info.tools;
  assert.deepEqual(tools, [{ name: "fine", description: "", workflowId: "w", timeoutMs: 300_000 }]);
});

test("the policy reads Pi Web's format; anything unknown allows all, as Pi Web did", () => {
  assert.deepEqual(parseSubagentPolicy(undefined), { mode: "all", allowed: [], overrides: {} });
  assert.deepEqual(parseSubagentPolicy({ mode: "allowed", allowed: ["explore", 3], overrides: { explore: { model: " a/b ", maxTurns: 2.7, isolation: "x" } } }), { mode: "allowed", allowed: ["explore"], overrides: { explore: { model: "a/b", maxTurns: 2 } } });
});

test("a builder session has read and the builder tools, nothing else, and the skill", () => {
  const { args, appendSystemPrompt } = builderLaunch();
  assert.deepEqual(args.slice(0, 2), ["--tools", ["read", ...BUILDER_TOOL_NAMES].join(",")]);
  for (const flag of ["--no-skills", "--no-extensions", "--no-mcp"]) assert.ok(args.includes(flag), flag);
  assert.deepEqual(appendSystemPrompt, [BUILDER_SKILL]);
  assert.equal(parseWorkflowBuilder({ version: 1, workflowId: "abc" }), "abc");
  assert.equal(parseWorkflowBuilder({ version: 1, workflowId: "a/b" }), undefined);
});
