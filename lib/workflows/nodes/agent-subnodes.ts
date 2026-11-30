// [agentic-fork] Sub-nodes of the Pi Agent (06-pi-agent.md §1, §5): they run nothing themselves;
// the agent reads their parameters through ctx.getSubNodes() and folds them into its plan.

import type { NodeType, PortSpec } from "../node-types";
import type { ConnectionType } from "../types";
import { FALLBACK_TRIGGERS, THINKING_LEVELS } from "../agent/plan";

function subNode(name: string, displayName: string, description: string, icon: string, port: ConnectionType, properties: NodeType["properties"], aliases: string[] = []): NodeType {
  const outputs: PortSpec[] = [{ type: port }];
  return {
    apiVersion: 1,
    name,
    displayName,
    description,
    icon,
    group: ["subnode"],
    aliases,
    versions: [1],
    defaultVersion: 1,
    inputs: [],
    outputs,
    properties,
  };
}

const thinkingOptions = [{ name: "Profile / model default", value: "" }, ...THINKING_LEVELS.map((level) => ({ name: level, value: level }))];

export const piModel = subNode("model", "Pi Model", "The agent's model, with fallbacks", "builtin:cpu", "ai_model", [
  { name: "model", displayName: "Model", type: "string", default: "", required: true, placeholder: "provider/modelId", typeOptions: { loadOptionsMethod: "models" } },
  { name: "thinking", displayName: "Reasoning", type: "options", default: "", options: thinkingOptions },
  {
    name: "fallbacks",
    displayName: "Fallback models",
    type: "fixedCollection",
    typeOptions: { multipleValues: true },
    default: {},
    options: [{
      name: "entries",
      displayName: "Fallback",
      type: "collection",
      default: {},
      options: [
        { name: "model", displayName: "Model", type: "string", default: "", placeholder: "provider/modelId", typeOptions: { loadOptionsMethod: "models" } },
        {
          name: "on",
          displayName: "When",
          type: "multiOptions",
          default: [...FALLBACK_TRIGGERS],
          options: [
            { name: "Rate limited", value: "rate_limit" },
            { name: "Overloaded", value: "overloaded" },
            { name: "Provider error", value: "provider_error" },
            { name: "Context too long", value: "context_overflow" },
          ],
        },
      ],
    }],
  },
], ["llm", "model", "provider"]);

export const piSubagent = subNode("subagent", "Subagent", "A profile the agent may delegate to, with its own model", "builtin:bot", "ai_subagent", [
  { name: "profile", displayName: "Profile", type: "string", default: "", required: true, typeOptions: { loadOptionsMethod: "agentProfiles" } },
  { name: "model", displayName: "Model", type: "string", default: "", placeholder: "Profile's model", typeOptions: { loadOptionsMethod: "models" } },
  { name: "thinking", displayName: "Reasoning", type: "options", default: "", options: thinkingOptions },
  { name: "maxTurns", displayName: "Max turns", type: "number", default: 0, typeOptions: { minValue: 0 }, hint: "0: the profile's" },
  {
    name: "isolation",
    displayName: "Isolation",
    type: "options",
    default: "inherit",
    options: [
      { name: "Profile's", value: "inherit" },
      { name: "Off", value: "off" },
      { name: "Git worktree", value: "worktree" },
    ],
  },
  {
    name: "runInBackground",
    displayName: "Background",
    type: "options",
    default: "inherit",
    options: [
      { name: "As the agent decides", value: "inherit" },
      { name: "Always", value: "true" },
      { name: "Never", value: "false" },
    ],
  },
], ["delegate", "helper", "child agent"]);

export const piSkills = subNode("skills", "Skills", "Which skills the agent has", "builtin:book", "ai_skills", [
  {
    name: "mode",
    displayName: "Skills",
    type: "options",
    default: "all",
    options: [
      { name: "All (discovered on demand)", value: "all" },
      { name: "Selected", value: "selected" },
      { name: "None", value: "none" },
    ],
  },
  { name: "skills", displayName: "Skill names", type: "string", default: "", placeholder: "review, testing", typeOptions: { loadOptionsMethod: "skills" }, displayOptions: { show: { mode: ["selected"] } } },
]);

export const piMcp = subNode("mcp", "MCP Servers", "Which MCP servers the agent connects", "builtin:plug", "ai_mcp", [
  { name: "servers", displayName: "Servers", type: "string", default: "", placeholder: "Empty: every server in mcp.json", typeOptions: { loadOptionsMethod: "mcpServers" } },
  {
    name: "exposure",
    displayName: "Tools as",
    type: "options",
    default: "",
    options: [
      { name: "As configured per server", value: "" },
      { name: "Direct tools", value: "direct" },
      { name: "Tool search", value: "toolSearch" },
      { name: "Code mode", value: "codemode" },
    ],
  },
], ["model context protocol", "servers"]);

export const piTools = subNode("tools", "Tools", "Built-in tools and extensions", "builtin:wrench", "ai_tools", [
  {
    name: "preset",
    displayName: "Preset",
    type: "options",
    default: "coding",
    options: [
      { name: "Coding (read, bash, edit, write)", value: "coding" },
      { name: "All coding tools", value: "full" },
      { name: "Read-only", value: "readOnly" },
      { name: "Chat only", value: "chatOnly" },
      { name: "Custom list", value: "custom" },
    ],
  },
  { name: "tools", displayName: "Tool names", type: "string", default: "read, grep, find, ls", displayOptions: { show: { preset: ["custom"] } } },
  {
    name: "extensions",
    displayName: "Extensions",
    type: "options",
    default: "all",
    options: [
      { name: "All enabled", value: "all" },
      { name: "Selected", value: "selected" },
      { name: "None", value: "none" },
    ],
  },
  { name: "extensionNames", displayName: "Extension names", type: "string", default: "", displayOptions: { show: { extensions: ["selected"] } } },
  { name: "allExtensionTools", displayName: "Every tool of those extensions", type: "boolean", default: true, displayOptions: { hide: { extensions: ["none"] } } },
  { name: "extensionTools", displayName: "Extension tools", type: "string", default: "", placeholder: "ext:codegraph, ext:web/search", displayOptions: { show: { allExtensionTools: [false] } } },
]);

export const piWorkflowTool = subNode("workflowTool", "Workflow Tool", "Another workflow the agent may call as a tool", "builtin:workflow-call", "ai_tool", [
  { name: "name", displayName: "Tool name", type: "string", default: "", required: true, placeholder: "lookup_customer" },
  { name: "description", displayName: "When to use it", type: "string", default: "", required: true, typeOptions: { rows: 3 } },
  { name: "workflowId", displayName: "Workflow", type: "string", default: "", required: true, typeOptions: { loadOptionsMethod: "workflows" } },
  { name: "inputSchema", displayName: "Input schema (JSON Schema)", type: "json", default: "", hint: "Empty: the fields of the workflow's Execute Workflow Trigger" },
  { name: "timeoutMs", displayName: "Timeout (ms)", type: "number", default: 300_000, typeOptions: { minValue: 1000 } },
], ["sub-workflow tool", "call workflow"]);

export const piMemory = subNode("memory", "Memory", "What the agent remembers between runs", "builtin:history", "ai_memory", [
  {
    name: "type",
    displayName: "Memory",
    type: "options",
    default: "session",
    options: [
      { name: "One session per memory key", value: "session" },
      { name: "Last answers as context", value: "window" },
    ],
  },
  { name: "windowSize", displayName: "Answers", type: "number", default: 5, typeOptions: { minValue: 1, maxValue: 50 }, displayOptions: { show: { type: ["window"] } } },
]);

export const piOutputParser = subNode("outputParser", "Structured Output", "The agent answers with JSON that matches a schema", "builtin:braces", "ai_outputParser", [
  {
    name: "schemaType",
    displayName: "Schema from",
    type: "options",
    default: "fromExample",
    options: [
      { name: "An example", value: "fromExample" },
      { name: "JSON Schema", value: "manual" },
    ],
  },
  { name: "example", displayName: "Example", type: "json", default: "{\n  \"summary\": \"\",\n  \"items\": [\"\"]\n}", displayOptions: { show: { schemaType: ["fromExample"] } } },
  { name: "schema", displayName: "JSON Schema", type: "json", default: "{\n  \"type\": \"object\",\n  \"properties\": {}\n}", displayOptions: { show: { schemaType: ["manual"] } } },
  { name: "maxCorrections", displayName: "Correction attempts", type: "number", default: 2, typeOptions: { minValue: 0, maxValue: 5 } },
], ["json", "schema", "parser", "structured"]);

export const AGENT_SUBNODES: readonly NodeType[] = [piModel, piSubagent, piSkills, piMcp, piTools, piWorkflowTool, piMemory, piOutputParser];
