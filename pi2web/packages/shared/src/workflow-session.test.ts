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
  const off = workflowRunLaunch(parseWorkflowRun(run({ resourceSnapshot: snapshot({ mcp: true }) })) ?? assert.fail(), { builtins: { mcp: false, toolSearch: true } });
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

test("a builder session has read and the builder tools, nothing else, the skill and the extensions", () => {
  const { args, appendSystemPrompt } = builderLaunch();
  assert.deepEqual(args.slice(0, 2), ["--tools", ["read", ...BUILDER_TOOL_NAMES].join(",")]);
  for (const flag of ["--no-skills", "--no-mcp"]) assert.ok(args.includes(flag), flag);
  // T9.3/1: extensions load as in a chat; the allow-list keeps their tools out.
  assert.ok(!args.includes("--no-extensions"));
  assert.deepEqual(appendSystemPrompt, [BUILDER_SKILL]);
  assert.equal(parseWorkflowBuilder({ version: 1, workflowId: "abc" }), "abc");
  assert.equal(parseWorkflowBuilder({ version: 1, workflowId: "a/b" }), undefined);
});

test("T9.3/3: Code mode, skills and extensions by name, `ext:` selectors as for a subagent", () => {
  const resolved = { builtins: { mcp: true, toolSearch: true }, extensionPaths: ["/ext/review.ts"], skillsText: "<skill name=\"lint\">Lint first.</skill>" };
  const named = workflowRunLaunch(parseWorkflowRun(run({ resourceSnapshot: snapshot({ tools: ["read", "codemode"], codemode: true, loadSkills: true, skills: ["lint"], loadExtensions: true, extensions: ["review"] }) })) ?? assert.fail(), resolved);
  assert.deepEqual(named.args, ["--tools", "read,codemode,Agent,get_subagent_result,steer_subagent", "--no-skills", "--no-extensions", "-e", "/ext/review.ts", "-e", "builtin:codemode", "--no-mcp"]);
  assert.deepEqual(named.appendSystemPrompt, ["Review.", resolved.skillsText]);
  // Code mode switched off in the settings: the tool goes with it.
  const off = workflowRunLaunch(parseWorkflowRun(run({ resourceSnapshot: snapshot({ tools: ["read", "codemode"], codemode: true }) })) ?? assert.fail(), { builtins: { mcp: true, toolSearch: true, codemode: false } });
  assert.deepEqual(off.args.slice(0, 2), ["--tools", "read,Agent,get_subagent_result,steer_subagent"]);
  assert.ok(!off.args.includes("builtin:codemode"));
  // Pi Web's `extensionToolSelectors`: every extension tool loads, the bridge narrows them; built-ins are added to none.
  const parsed = parseWorkflowRun(run({ resourceSnapshot: snapshot({ loadExtensions: true, extensionToolSelectors: ["ext:review"], disallowedExtensionToolSelectors: ["ext:review/delete"] }) }));
  assert.deepEqual([parsed?.snapshot?.extensionTools, parsed?.snapshot?.disallowedExtensionTools], [["ext:review"], ["ext:review/delete"]]);
  assert.deepEqual(workflowRunLaunch(parsed ?? assert.fail()).args.slice(0, 3), ["--no-builtin-tools", "--tools", "+read,+grep"]);
  // A selector that is no `ext:` selector makes the snapshot unreadable: no launch with more tools.
  assert.equal(parseWorkflowRun(run({ resourceSnapshot: snapshot({ loadExtensions: true, extensionToolSelectors: ["bash"] }) })), undefined);
});
