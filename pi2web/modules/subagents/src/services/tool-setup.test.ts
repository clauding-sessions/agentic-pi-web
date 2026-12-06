// How a profile becomes a new child's snapshot and first message (tool-setup.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SubagentProfile } from "./profiles.ts";
import { childTask, launchOf, launchRefusal } from "./tool-setup.ts";

const profile = (extra: Partial<SubagentProfile> = {}): SubagentProfile => ({
  name: "p", displayName: "P", description: "d", systemPrompt: "Work.", tools: ["read"], loadSkills: false, loadExtensions: false,
  promptMode: "append", inheritContext: false, runInBackground: false, enabled: true, scope: "global", ...extra,
});

test("`codemode: inherit` follows the parent, `on` always; a chat-only profile never gets it", () => {
  assert.deepEqual(launchOf(profile({ codemode: "inherit" }), { codemode: true }).tools, ["read", "codemode"]);
  assert.equal(launchOf(profile({ codemode: "inherit" }), { codemode: false }).codemode, undefined);
  assert.equal(launchOf(profile({ codemode: "on" })).codemode, true);
  assert.equal(launchOf(profile({ tools: [], codemode: "inherit" }), { codemode: true }).codemode, undefined);
  assert.match(launchRefusal(profile({ tools: [], codemode: "on" })) ?? "", /chat-only/);
  assert.match(launchRefusal(profile({ tools: [], mcp: "on" })) ?? "", /MCP cannot/);
  assert.equal(launchRefusal(profile({ codemode: "on", mcp: "on" })), undefined);
});

test("the parent's context goes into the prompt, or with a chat-only child's task; files follow the task", () => {
  const share = { codemode: false, context: '[{"role":"user"}]', files: [{ path: "a.txt", content: "A" }] };
  assert.match(launchOf(profile(), share).appendSystemPrompt[1] ?? "", /parent session\. Use it only as background for the delegated task:\n\[\{"role":"user"\}\]$/);
  assert.match(launchOf(profile({ promptMode: "replace" }), share).exactSystemPrompt ?? "", /^Work\.\n\nThe following is the active conversation context/);
  assert.equal(childTask("Do it", profile(), share), 'Do it\n\n<documents>\n<document path="a.txt">\nA\n</document>\n</documents>');
  const chatOnly = profile({ tools: [] });
  assert.deepEqual(launchOf(chatOnly, share).appendSystemPrompt, ["Work."]);
  assert.match(childTask("Do it", chatOnly, share), /<\/documents>\n\nThe following is the active conversation context/);
  assert.equal(childTask("Do it", profile(), { files: [] }), "Do it");
});
