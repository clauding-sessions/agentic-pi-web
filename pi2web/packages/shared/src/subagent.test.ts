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
