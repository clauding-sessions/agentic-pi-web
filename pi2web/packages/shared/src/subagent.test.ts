// How a child's recorded resources become pi's options (subagent.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSubagentSnapshot, subagentLaunch } from "./subagent.ts";

const snapshot = (extra: Record<string, unknown> = {}) => ({ version: 1, appendSystemPrompt: ["Be brief."], tools: ["read", "grep"], loadSkills: false, loadExtensions: false, ...extra });

test("a child runs with its built-in tools only, no skills, extensions or MCP, and never the subagent tools", () => {
  const launch = subagentLaunch(parseSubagentSnapshot(snapshot()) ?? assert.fail());
  assert.deepEqual(launch.args, ["--tools", "read,grep", "--exclude-tools", "Agent,get_subagent_result,steer_subagent", "--no-skills", "--no-extensions", "--no-mcp"]);
  assert.deepEqual(launch.appendSystemPrompt, ["Be brief."]);
  assert.equal(launch.systemPrompt, undefined);
});

test("extensions that all count add the built-ins to none; an exact prompt replaces pi's and appends nothing", () => {
  const launch = subagentLaunch(parseSubagentSnapshot(snapshot({ loadExtensions: true, loadSkills: true, mcp: true, allExtensionTools: true, exactSystemPrompt: "Only this." })) ?? assert.fail());
  assert.deepEqual(launch.args, ["--no-builtin-tools", "--tools", "+read,+grep", "--exclude-tools", "Agent,get_subagent_result,steer_subagent"]);
  assert.equal(launch.systemPrompt, "Only this.");
  assert.deepEqual(launch.appendSystemPrompt, [""]);
  assert.deepEqual(subagentLaunch(parseSubagentSnapshot(snapshot({ tools: [] })) ?? assert.fail()).args.slice(0, 1), ["--no-tools"]);
});

test("a damaged snapshot is no snapshot; tools Pi2Web does not run are dropped, never widened", () => {
  assert.equal(parseSubagentSnapshot(undefined), undefined);
  assert.equal(parseSubagentSnapshot(snapshot({ version: 2 })), undefined);
  assert.equal(parseSubagentSnapshot(snapshot({ tools: "read" })), undefined);
  assert.equal(parseSubagentSnapshot(snapshot({ exactSystemPrompt: 3 })), undefined);
  assert.deepEqual(parseSubagentSnapshot(snapshot({ tools: ["read", "codemode", "Agent", "kettle_tool"] }))?.tools, ["read"]);
  assert.equal(parseSubagentSnapshot(snapshot({ allExtensionTools: true }))?.allExtensionTools, undefined, "only with extensions");
});

test("a child with MCP but no extensions loads the built-in MCP and tool search, and reaches MCP tools through its allow-list", () => {
  const launch = subagentLaunch(parseSubagentSnapshot(snapshot({ mcp: true })) ?? assert.fail());
  assert.deepEqual(launch.args, ["--tools", "read,grep,tool_search,mcp__*", "--exclude-tools", "Agent,get_subagent_result,steer_subagent", "--no-skills", "--no-extensions", "-e", "builtin:mcp", "-e", "builtin:tool-search"]);
  // Turned off in the settings: an explicit -e would override that, so MCP stays off.
  const off = subagentLaunch(parseSubagentSnapshot(snapshot({ mcp: true })) ?? assert.fail(), { builtins: { mcp: false, toolSearch: true } });
  assert.deepEqual(off.args.slice(-2), ["--no-extensions", "--no-mcp"]);
  assert.deepEqual(off.args.slice(0, 2), ["--tools", "read,grep"]);
  const noSearch = subagentLaunch(parseSubagentSnapshot(snapshot({ mcp: true, loadExtensions: true })) ?? assert.fail(), { builtins: { mcp: true, toolSearch: false } });
  assert.deepEqual(noSearch.args.slice(0, 2), ["--tools", "read,grep,mcp__*"]);
  assert.ok(!noSearch.args.includes("-e"), "with extensions, the settings load the built-ins");
});

test("named extensions and skills load only what the server found; Code mode follows the settings", () => {
  const named = parseSubagentSnapshot(snapshot({ tools: ["read", "codemode"], codemode: true, loadExtensions: true, allExtensionTools: true, extensions: ["teapot"], loadSkills: true, skills: ["tea"] })) ?? assert.fail();
  const resolved = { builtins: { mcp: true, toolSearch: true, codemode: true }, extensionPaths: ["/x/teapot.ts"], skillsText: "## Skill: tea" };
  const launch = subagentLaunch(named, resolved);
  assert.deepEqual(launch.args, ["--no-builtin-tools", "--tools", "+read,+codemode", "--exclude-tools", "Agent,get_subagent_result,steer_subagent", "--no-skills", "--no-extensions", "-e", "/x/teapot.ts", "-e", "builtin:codemode", "--no-mcp"]);
  assert.deepEqual(launch.appendSystemPrompt, ["Be brief.", "## Skill: tea"]);
  const off = subagentLaunch(named, { ...resolved, builtins: { ...resolved.builtins, codemode: false } });
  assert.equal(off.args[2], "+read");
  assert.ok(!off.args.includes("builtin:codemode"));
  // An exact prompt takes the skills after it.
  const exact = subagentLaunch(parseSubagentSnapshot(snapshot({ loadSkills: true, skills: ["tea"], exactSystemPrompt: "Only this." })) ?? assert.fail(), resolved);
  assert.equal(exact.systemPrompt, "Only this.\n\n## Skill: tea");
  // `codemode` among the tools counts only with the switch; a damaged list makes the snapshot unreadable.
  assert.deepEqual(parseSubagentSnapshot(snapshot({ tools: ["read", "codemode"] }))?.tools, ["read"]);
  assert.equal(parseSubagentSnapshot(snapshot({ loadSkills: true, skills: ["", "x"] })), undefined);
});
