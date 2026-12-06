// resolveAgentPlan (06-pi-agent.md §4): the agent node, its sub-nodes and the agent
// profile become one plan. Precedence: sub-node > node override > profile > Pi defaults. Pure: the
// profile, model lookup and target schemas come in through `PlanSources`, so it is unit-tested.

import { WorkflowError } from "../errors.ts";
import { planHash } from "./plan-hash.ts";
import type { SubagentOverride, SubagentPolicy, WorkflowSessionTool } from "@pi2web/shared/workflow-session";
import type { WorkflowResourceSnapshot } from "./meta.ts";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const FALLBACK_TRIGGERS = ["rate_limit", "overloaded", "provider_error", "context_overflow"] as const;
export type FallbackTrigger = typeof FALLBACK_TRIGGERS[number];

const DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const BUILTIN_TOOLS = new Set([...DEFAULT_TOOLS, "powershell"]);
export const TOOL_PRESETS: Record<string, string[] | undefined> = {
  configured: undefined,
  coding: ["read", "bash", "edit", "write"],
  default: ["read", "bash", "edit", "write"],
  full: [...DEFAULT_TOOLS],
  readOnly: ["read", "grep", "find", "ls"],
  "read-only": ["read", "grep", "find", "ls"],
  chatOnly: [],
  none: [],
};

/** The part of a SubagentProfile (the server's subagent profiles) a plan reads. */
export interface PlanProfile {
  name: string;
  systemPrompt: string;
  tools: string[];
  extensionTools?: string[];
  disallowedExtensionTools?: string[];
  skills?: string[];
  extensions?: string[];
  loadSkills: boolean;
  loadExtensions: boolean;
  codemode?: "inherit" | "on" | "off";
  mcp?: "on" | "off";
  model?: string;
  thinking?: string;
  maxTurns?: number;
  promptMode: "replace" | "append";
  isolation?: "worktree" | "off";
  color?: string;
  enabled: boolean;
}

export interface ModelRef {
  provider: string;
  modelId: string;
  thinkingLevel?: string;
}

export interface PlanSources {
  profile(name: string): PlanProfile | undefined;
  /** `provider/modelId[:level]` or a bare id, as pi's --model reads it; throws when unknown. */
  resolveModel(reference: string): ModelRef;
  /** The Execute Workflow Trigger's input schema of a target workflow. */
  workflowInputSchema?(workflowId: string): Record<string, unknown> | undefined;
  subagentsEnabled(): boolean;
  /** Whether a new chat session in the plan's folder starts with Code mode (a profile's `inherit`). */
  codemodeDefault?(): boolean;
}

/** Sub-node parameters, read through their handles (expressions see the current item). */
export interface PlanSubNode {
  type: string;
  name: string;
  get<T = unknown>(name: string, fallback?: T): T;
}

export interface PlanInput {
  params: {
    agentProfile?: string;
    cwd: string;
    model?: string;
    thinking?: string;
    tools?: string;
    toolList?: string;
    systemPromptMode?: "profile" | "append" | "replace";
    systemPrompt?: string;
    subagents?: "connected" | "all" | "none";
    isolation?: "" | "off" | "worktree";
    maxTurns?: number;
  };
  subNodes: PlanSubNode[];
}

export interface OutputParserSpec {
  schema: Record<string, unknown>;
  maxCorrections: number;
}

export interface AgentPlan {
  cwd: string;
  model?: ModelRef;
  fallbacks: { model: ModelRef; on: FallbackTrigger[] }[];
  /** undefined: a session with Pi2Web's own resources and `toolNames`. */
  resourceSnapshot?: WorkflowResourceSnapshot;
  toolNames?: string[];
  subagentPolicy: SubagentPolicy;
  workflowTools: WorkflowSessionTool[];
  maxTurns: number;
  isolation: "off" | "worktree";
  outputParser?: OutputParserSpec;
  memory?: { type: "session" | "window"; windowSize: number };
  profileName?: string;
  profileColor?: string;
  /** The profile as resolved for this run (execution_data.resolved_profiles). */
  frozenProfile?: PlanProfile;
  profileHash: string;
  hints: string[];
}

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map((entry) => entry.trim()).filter(Boolean);
  return String(value ?? "").split(/[\n,]+/).map((entry) => entry.trim()).filter(Boolean);
}

function invalid(message: string): never {
  throw new WorkflowError("invalid_parameter", message);
}

function thinkingLevel(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (!(THINKING_LEVELS as readonly string[]).includes(String(value))) invalid(`Unknown reasoning level "${String(value)}"`);
  return String(value);
}

/** JSON Schema of an example value (06 §5.3 pi.outputParser `fromExample`). */
export function schemaFromExample(value: unknown): Record<string, unknown> {
  if (value === null) return { type: "null" };
  if (Array.isArray(value)) return { type: "array", ...(value.length ? { items: schemaFromExample(value[0]) } : {}) };
  if (typeof value === "object") {
    const properties = Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, schemaFromExample(entry)]));
    return { type: "object", properties, required: Object.keys(properties) };
  }
  if (typeof value === "number") return { type: Number.isInteger(value) ? "integer" : "number" };
  if (typeof value === "boolean") return { type: "boolean" };
  return { type: "string" };
}

function parseJsonParam(value: unknown, label: string): unknown {
  if (value && typeof value === "object") return value;
  const text = String(value ?? "").trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return invalid(`${label} is not valid JSON`);
  }
}

const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;

export function resolveAgentPlan(input: PlanInput, sources: PlanSources): AgentPlan {
  const { params } = input;
  const hints: string[] = [];
  const byType = (type: string) => input.subNodes.filter((node) => node.type === type);
  const one = (type: string) => byType(type)[0];

  // ---- profile
  const profileName = params.agentProfile?.trim() || undefined;
  const profile = profileName ? sources.profile(profileName) : undefined;
  if (profileName && !profile) throw new WorkflowError("agent_profile_not_found", `Agent profile "${profileName}" does not exist or is switched off`);

  // ---- model, thinking, fallbacks
  const modelNode = one("pi.model");
  const modelReference = (modelNode ? String(modelNode.get("model", "") ?? "") : "").trim() || params.model?.trim() || profile?.model?.trim() || "";
  let model: ModelRef | undefined;
  if (modelReference) {
    try {
      model = sources.resolveModel(modelReference);
    } catch (error) {
      throw new WorkflowError("model_not_found", error instanceof Error ? error.message : `Model "${modelReference}" was not found`);
    }
  }
  const thinking = thinkingLevel(modelNode?.get("thinking", "")) ?? thinkingLevel(params.thinking) ?? thinkingLevel(profile?.thinking) ?? model?.thinkingLevel;
  if (model) model = { provider: model.provider, modelId: model.modelId, ...(thinking ? { thinkingLevel: thinking } : {}) };
  const fallbacks: AgentPlan["fallbacks"] = [];
  if (modelNode) {
    const raw = modelNode.get<{ entries?: unknown[] } | undefined>("fallbacks", undefined);
    for (const entry of Array.isArray(raw?.entries) ? raw.entries : []) {
      const record = (entry ?? {}) as Record<string, unknown>;
      const reference = String(record.model ?? "").trim();
      if (!reference) continue;
      const on = list(record.on).filter((value): value is FallbackTrigger => (FALLBACK_TRIGGERS as readonly string[]).includes(value));
      try {
        fallbacks.push({ model: sources.resolveModel(reference), on: on.length ? on : [...FALLBACK_TRIGGERS] });
      } catch (error) {
        throw new WorkflowError("model_not_found", `Fallback model: ${error instanceof Error ? error.message : reference}`);
      }
    }
  }

  // ---- resources: profile, then the tools / skills / MCP sub-nodes and the system prompt
  const toolsNode = one("pi.tools");
  const skillsNode = one("pi.skills");
  const mcpNode = one("pi.mcp");
  const workflowToolNodes = byType("pi.workflowTool");
  const systemPromptMode = params.systemPromptMode ?? "profile";
  const systemPrompt = String(params.systemPrompt ?? "");
  const needsSnapshot = Boolean(profile || toolsNode || skillsNode || mcpNode || (systemPromptMode !== "profile" && systemPrompt.trim()));

  let resourceSnapshot: WorkflowResourceSnapshot | undefined;
  let toolNames: string[] | undefined;
  if (!needsSnapshot) {
    const preset = params.tools ?? "configured";
    toolNames = preset === "custom" ? list(params.toolList) : TOOL_PRESETS[preset];
    if (preset !== "custom" && !(preset in TOOL_PRESETS)) invalid(`Unknown tool preset "${preset}"`);
  } else {
    // Pi's defaults when no profile: coding tools, every extension and skill, MCP as configured.
    const base: PlanProfile = profile ?? {
      name: "",
      systemPrompt: "",
      tools: params.tools && params.tools !== "configured" && params.tools !== "custom" ? [...(TOOL_PRESETS[params.tools] ?? DEFAULT_TOOLS)] : params.tools === "custom" ? list(params.toolList) : [...DEFAULT_TOOLS],
      loadSkills: true,
      loadExtensions: true,
      mcp: "on",
      codemode: "off",
      promptMode: "append",
      enabled: true,
    };
    let tools = base.tools.filter((name) => BUILTIN_TOOLS.has(name));
    let loadExtensions = base.loadExtensions;
    let extensions = base.extensions;
    let extensionToolSelectors = base.extensionTools;
    let loadSkills = base.loadSkills;
    let skills = base.skills;
    let mcp = base.mcp === "on";
    let mcpServers: string[] | undefined;
    let mcpExposure: WorkflowResourceSnapshot["mcpExposure"];
    let codemode = base.codemode === "on";
    if (toolsNode) {
      const preset = String(toolsNode.get("preset", "coding"));
      tools = preset === "custom" ? list(toolsNode.get("tools", "")).filter((name) => BUILTIN_TOOLS.has(name) || name === "codemode") : [...(TOOL_PRESETS[preset] ?? DEFAULT_TOOLS)];
      if (tools.includes("codemode")) {
        codemode = true;
        tools = tools.filter((name) => name !== "codemode");
      }
      const extensionMode = String(toolsNode.get("extensions", "all"));
      loadExtensions = extensionMode !== "none";
      extensions = extensionMode === "selected" ? list(toolsNode.get("extensionNames", "")) : undefined;
      extensionToolSelectors = toolsNode.get<boolean>("allExtensionTools", true) === false ? list(toolsNode.get("extensionTools", "")).map((name) => (name.startsWith("ext:") ? name : `ext:${name}`)) : undefined;
      if (preset === "chatOnly") {
        loadExtensions = false;
        loadSkills = false;
        mcp = false;
      }
    }
    if (skillsNode) {
      const mode = String(skillsNode.get("mode", "all"));
      loadSkills = mode !== "none";
      skills = mode === "selected" ? list(skillsNode.get("skills", "")) : undefined;
    }
    if (mcpNode) {
      mcp = true;
      const servers = list(mcpNode.get("servers", ""));
      mcpServers = servers.length ? servers : undefined;
      const exposure = String(mcpNode.get("exposure", ""));
      if (exposure === "direct" || exposure === "toolSearch" || exposure === "codemode") mcpExposure = exposure;
      if (exposure === "codemode") codemode = true;
    }
    // `inherit` follows what a new chat in the folder starts with; a chat-only agent stays one.
    if (base.codemode === "inherit" && !codemode && sources.codemodeDefault?.() === true && (tools.length || loadSkills || loadExtensions || mcp)) codemode = true;
    const chatOnly = tools.length === 0 && !loadSkills && !loadExtensions && !mcp && !codemode;
    if (chatOnly && mcpNode) invalid("A chat-only agent cannot connect MCP servers");
    // System prompt: the profile's, then the node's append or replace (06 §4).
    const promptMode = systemPromptMode === "replace" ? "replace" : systemPromptMode === "append" ? "append" : base.promptMode;
    const appendSystemPrompt = base.systemPrompt ? [base.systemPrompt] : [];
    let exactSystemPrompt: string | undefined = (chatOnly || promptMode === "replace") && base.systemPrompt ? base.systemPrompt : undefined;
    if (systemPromptMode === "append" && systemPrompt.trim()) appendSystemPrompt.push(systemPrompt);
    if (systemPromptMode === "replace" && systemPrompt.trim()) {
      exactSystemPrompt = systemPrompt;
      appendSystemPrompt.splice(0, appendSystemPrompt.length, systemPrompt);
    }
    if (chatOnly && exactSystemPrompt === undefined) exactSystemPrompt = appendSystemPrompt[0] ?? "";
    const allExtensionTools = loadExtensions && extensionToolSelectors === undefined;
    resourceSnapshot = {
      version: 1,
      appendSystemPrompt,
      tools: codemode ? [...new Set([...tools, "codemode"])] : [...new Set(tools)],
      loadSkills,
      loadExtensions,
      ...(skills !== undefined ? { skills } : {}),
      ...(extensions !== undefined ? { extensions } : {}),
      ...(codemode ? { codemode: true as const } : {}),
      ...(mcp ? { mcp: true as const } : {}),
      ...(allExtensionTools ? { allExtensionTools: true as const } : {}),
      ...(exactSystemPrompt !== undefined ? { exactSystemPrompt } : {}),
      ...(mcpServers ? { mcpServers } : {}),
      ...(mcpExposure ? { mcpExposure } : {}),
      ...(loadExtensions && extensionToolSelectors?.length ? { extensionToolSelectors } : {}),
      ...(loadExtensions && base.disallowedExtensionTools?.length ? { disallowedExtensionToolSelectors: base.disallowedExtensionTools } : {}),
    };
  }

  // ---- subagents (06 §5.2)
  const subagentNodes = byType("pi.subagent");
  const subagentsMode = params.subagents ?? "connected";
  const overrides: Record<string, SubagentOverride> = {};
  const connected: string[] = [];
  for (const node of subagentNodes) {
    const name = String(node.get("profile", "") ?? "").trim();
    if (!name) invalid(`Subagent "${node.name}" needs a profile`);
    if (!sources.profile(name)) throw new WorkflowError("agent_profile_not_found", `Subagent profile "${name}" does not exist or is switched off`);
    connected.push(name);
    const override: SubagentOverride = {};
    const subModel = String(node.get("model", "") ?? "").trim();
    if (subModel) {
      try {
        const resolved = sources.resolveModel(subModel);
        override.model = `${resolved.provider}/${resolved.modelId}`;
      } catch (error) {
        throw new WorkflowError("model_not_found", `Subagent "${node.name}": ${error instanceof Error ? error.message : subModel}`);
      }
    }
    const subThinking = thinkingLevel(node.get("thinking", ""));
    if (subThinking) override.thinking = subThinking;
    const turns = Number(node.get("maxTurns", 0));
    if (Number.isFinite(turns) && turns > 0) override.maxTurns = Math.floor(turns);
    const isolation = String(node.get("isolation", "inherit"));
    if (isolation === "off" || isolation === "worktree") override.isolation = isolation;
    const background = String(node.get("runInBackground", "inherit"));
    if (background === "true" || background === "false") override.runInBackground = background === "true";
    overrides[name] = override;
  }
  const subagentPolicy: SubagentPolicy = subagentsMode === "none"
    ? { mode: "none", allowed: [], overrides: {} }
    : subagentsMode === "all"
      ? { mode: "all", allowed: [], overrides }
      : connected.length ? { mode: "allowed", allowed: [...new Set(connected)], overrides } : { mode: "none", allowed: [], overrides: {} };
  if (subagentPolicy.mode !== "none" && (subagentsMode === "all" || connected.length) && !sources.subagentsEnabled()) {
    throw new WorkflowError("subagents_disabled", "This agent uses subagents, but subagents are switched off in Settings › Agents");
  }

  // ---- workflow tools (06 §5.3)
  const workflowTools: WorkflowSessionTool[] = [];
  for (const node of workflowToolNodes) {
    const name = String(node.get("name", "") ?? "").trim();
    if (!TOOL_NAME.test(name)) invalid(`Workflow tool "${node.name}": the name must match [a-z][a-z0-9_]{0,63}`);
    if (workflowTools.some((tool) => tool.name === name)) invalid(`Two workflow tools are named "${name}"`);
    const workflowId = String(node.get("workflowId", "") ?? "").trim();
    if (!workflowId) invalid(`Workflow tool "${node.name}" needs a workflow`);
    const schema = parseJsonParam(node.get("inputSchema", ""), `Input schema of "${node.name}"`) as Record<string, unknown> | undefined;
    const timeoutMs = Number(node.get("timeoutMs", 300_000));
    workflowTools.push({
      name,
      description: String(node.get("description", "") ?? ""),
      workflowId,
      ...(() => {
        const inputSchema = schema ?? sources.workflowInputSchema?.(workflowId);
        return inputSchema ? { inputSchema } : {};
      })(),
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 300_000,
    });
  }
  if (workflowTools.length && !resourceSnapshot && toolNames !== undefined && toolNames.length === 0) {
    hints.push("Workflow tools are not offered to a chat-only agent");
  }

  // ---- memory, output parser, limits
  const memoryNode = one("pi.memory");
  const memory = memoryNode
    ? { type: (String(memoryNode.get("type", "session")) === "window" ? "window" : "session") as "session" | "window", windowSize: Math.min(Math.max(Number(memoryNode.get("windowSize", 5)) || 5, 1), 50) }
    : undefined;
  const parserNode = one("pi.outputParser");
  let outputParser: OutputParserSpec | undefined;
  if (parserNode) {
    const schemaType = String(parserNode.get("schemaType", "fromExample"));
    const raw = parseJsonParam(parserNode.get(schemaType === "manual" ? "schema" : "example", ""), schemaType === "manual" ? "The output schema" : "The output example");
    if (raw === undefined) invalid(`"${parserNode.name}" needs ${schemaType === "manual" ? "a schema" : "an example"}`);
    const schema = schemaType === "manual" ? raw as Record<string, unknown> : schemaFromExample(raw);
    const corrections = Number(parserNode.get("maxCorrections", 2));
    outputParser = { schema, maxCorrections: Number.isFinite(corrections) ? Math.min(Math.max(Math.floor(corrections), 0), 5) : 2 };
  }
  const maxTurns = params.maxTurns && params.maxTurns > 0 ? params.maxTurns : profile?.maxTurns ?? 50;
  const isolation = params.isolation === "off" || params.isolation === "worktree" ? params.isolation : profile?.isolation === "worktree" ? "worktree" : "off";

  const profileHash = planHash({ resourceSnapshot, toolNames, model, subagentPolicy, workflowTools });
  return {
    cwd: params.cwd,
    ...(model ? { model } : {}),
    fallbacks,
    ...(resourceSnapshot ? { resourceSnapshot } : {}),
    ...(toolNames !== undefined ? { toolNames } : {}),
    subagentPolicy,
    workflowTools,
    maxTurns,
    isolation,
    ...(outputParser ? { outputParser } : {}),
    ...(memory ? { memory } : {}),
    ...(profile ? { profileName: profile.name, frozenProfile: structuredClone(profile), ...(profile.color ? { profileColor: profile.color } : {}) } : {}),
    profileHash,
    hints,
  };
}
