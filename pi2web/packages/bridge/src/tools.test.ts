// The bridge's tool presets (tools.ts): a pin replaces the built-ins and keeps
// every other tool, clearing it returns to pi's `defaultTools`, Chat only's
// runs get the context files alone, and a read-only selection blocks MCP tools
// their server does not mark read-only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BeforeAgentStartEvent, ExtensionApi, ToolInfoView } from "./pi-api.ts";
import { resolveDefaultTools, ToolPresets } from "./tools.ts";

function fakePi(active: string[], settings: { defaultTools?: unknown } = {}) {
  const state = { active: [...active], entries: [] as [string, unknown][] };
  const tools: ToolInfoView[] = [
    ...["read", "bash", "edit", "write", "grep", "find", "ls"].map((name) => ({ name, description: name })),
    { name: "kettle", description: "an extension's" },
    { name: "tool_search", description: "hidden", exposure: "hidden" },
    { name: "mcp__docs__search", description: "", annotations: { readOnlyHint: true } },
    { name: "mcp__docs__delete", description: "" },
  ] as ToolInfoView[];
  const pi = {
    getActiveTools: () => [...state.active],
    getAllTools: () => tools,
    setActiveTools: (names: string[]) => (state.active = names),
    getSettings: () => settings,
    appendEntry: (type: string, data: unknown) => state.entries.push([type, data]),
  } as unknown as ExtensionApi;
  return { pi, state };
}

const custom = (customType: string, data: unknown) => ({ type: "custom", customType, data });
const prompt = (contents: string[]) => ({ type: "before_agent_start", systemPromptOptions: { contextFiles: contents.map((content, i) => ({ path: `/a/${i}`, content })) } }) as BeforeAgentStartEvent;

test("defaultTools: plain names replace pi's defaults, +/- change them, [] is none", () => {
  assert.deepEqual(resolveDefaultTools(undefined), ["read", "bash", "edit", "write"]);
  assert.deepEqual(resolveDefaultTools(["read", "grep"]), ["read", "grep"]);
  assert.deepEqual(resolveDefaultTools(["+grep", "-bash"]), ["read", "edit", "write", "grep"]);
  assert.deepEqual(resolveDefaultTools([]), []);
  assert.deepEqual(resolveDefaultTools(["read", "kettle"]), ["read"], "only built-ins");
});

test("a pin from the session replaces the built-ins at start and keeps other tools", () => {
  const { pi, state } = fakePi(["read", "bash", "edit", "write", "kettle"]);
  new ToolPresets(pi).load([custom("pi-web:tool-selection", { version: 1, tools: ["read", "grep"] }), custom("pi-web:tool-selection", { version: 2, tools: ["bash"] })]);
  assert.deepEqual(state.active, ["kettle", "read", "grep"]);
});

test("set records the pin and applies it; clearing returns to defaultTools; a bad name is refused", () => {
  const { pi, state } = fakePi(["read", "bash", "kettle"], { defaultTools: ["read", "bash", "grep"] });
  const presets = new ToolPresets(pi);
  presets.load([]);
  presets.set({ toolNames: ["read", "ls"] });
  assert.deepEqual(state.active, ["kettle", "read", "ls"]);
  presets.set({});
  assert.deepEqual(state.active, ["kettle", "read", "bash", "grep"]);
  assert.deepEqual(state.entries, [
    ["pi-web:tool-selection", { version: 1, tools: ["read", "ls"] }],
    ["pi-web:tool-selection", { version: 1, cleared: true }],
  ]);
  assert.throws(() => presets.set({ toolNames: ["read", "kettle"] }), /built-in/);
  assert.equal(state.entries.length, 2);
  assert.deepEqual(presets.list().filter((tool) => tool.active).map((tool) => tool.name), ["read", "bash", "grep", "kettle"]);
  assert.equal(presets.list().some((tool) => tool.name === "tool_search"), false, "hidden tools are not listed");
});

test("Chat only: the context files alone are the prompt; other pins keep pi's", () => {
  const { pi } = fakePi([]);
  const presets = new ToolPresets(pi);
  presets.load([custom("pi-web:tool-selection", { version: 1, tools: [] })]);
  assert.deepEqual(presets.systemPrompt(prompt(["# Rules", "be brief"])), { systemPrompt: "# Rules\n\nbe brief" });
  assert.deepEqual(presets.systemPrompt(prompt([])), { systemPrompt: "" });
  presets.set({ toolNames: ["read"] });
  assert.equal(presets.systemPrompt(prompt(["x"])), undefined);
});

test("a read-only pin, read-only subagent or workflow agent runs only MCP tools marked read-only", () => {
  const { pi } = fakePi(["read"]);
  const presets = new ToolPresets(pi);
  presets.load([]);
  assert.equal(presets.mcpBlock("mcp__docs__delete"), undefined, "no pin");
  presets.set({ toolNames: ["read", "grep"] });
  assert.equal(presets.mcpBlock("mcp__docs__search"), undefined);
  assert.match(presets.mcpBlock("mcp__docs__delete") ?? "", /read-only tool selection/);
  assert.equal(presets.mcpBlock("kettle"), undefined, "not an MCP tool");
  presets.set({ toolNames: ["read", "bash"] });
  assert.equal(presets.mcpBlock("mcp__docs__delete"), undefined, "bash can change things anyway");

  const child = new ToolPresets(fakePi(["read"]).pi);
  child.load([custom("pi-web:subagent", { version: 1, resourceSnapshot: { tools: ["read", "ls"] } })]);
  assert.match(child.mcpBlock("mcp__docs__delete") ?? "", /agent's profile gives it read-only tools/);

  const agent = new ToolPresets(fakePi(["read"]).pi);
  agent.load([custom("pi-web:workflow-run", { version: 1, resourceSnapshot: { tools: ["read"] } })]);
  assert.match(agent.mcpBlock("mcp__docs__delete") ?? "", /agent's profile gives it read-only tools/);
  const unpinned = new ToolPresets(fakePi(["read"]).pi);
  unpinned.load([custom("pi-web:workflow-run", { version: 1 })]);
  assert.equal(unpinned.mcpBlock("mcp__docs__delete"), undefined, "no snapshot: the pin decides");
});
