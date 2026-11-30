// [agentic-fork] Reads the resources of a workflow agent session from its workflow-run entry, the
// way lib/subagents.ts reads a subagent's (06 §5.1, §10): startRpcSession() builds the session
// from this, so it keeps its tools, skills, MCP servers and subagent policy when reopened.

import { parseSubagentResourceSnapshot, type SubagentSessionResources } from "../../subagents";
import { readWorkflowRunMetadata, type SubagentPolicy, type WorkflowRunMetadata, type WorkflowToolSpec } from "./meta";
import { readWorkflowBuilderMetadata, type WorkflowBuilderMetadata } from "../builder/meta";
import { BUILDER_SKILL } from "../builder/skill";

export interface WorkflowSessionResources {
  /** null for a builder session. */
  meta: WorkflowRunMetadata | null;
  /** A workflow's builder session (10-builder.md §1): `read` plus the builder tools, nothing else. */
  builder?: WorkflowBuilderMetadata;
  /** null: the session runs with Pi Web's own resources. */
  resources: SubagentSessionResources | null;
  /** A snapshot was written but does not validate: the session must not open unrestricted. */
  invalid: boolean;
  policy: SubagentPolicy;
  workflowTools: WorkflowToolSpec[];
  mcpServers?: string[];
  mcpExposure?: "direct" | "toolSearch" | "codemode";
  extensionToolSelectors?: string[];
  disallowedExtensionToolSelectors?: string[];
}

const ALL_SUBAGENTS: SubagentPolicy = { mode: "all", allowed: [], overrides: {} };

function names(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0) : undefined;
}

export function parseSubagentPolicy(value: unknown): SubagentPolicy {
  if (!value || typeof value !== "object") return ALL_SUBAGENTS;
  const record = value as Record<string, unknown>;
  const mode = record.mode === "none" || record.mode === "allowed" || record.mode === "all" ? record.mode : "all";
  const overrides: SubagentPolicy["overrides"] = {};
  if (record.overrides && typeof record.overrides === "object") {
    for (const [profile, raw] of Object.entries(record.overrides as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object") continue;
      const entry = raw as Record<string, unknown>;
      overrides[profile] = {
        ...(typeof entry.model === "string" && entry.model.trim() ? { model: entry.model.trim() } : {}),
        ...(typeof entry.thinking === "string" && entry.thinking ? { thinking: entry.thinking } : {}),
        ...(typeof entry.maxTurns === "number" && entry.maxTurns > 0 ? { maxTurns: Math.floor(entry.maxTurns) } : {}),
        ...(entry.isolation === "off" || entry.isolation === "worktree" ? { isolation: entry.isolation } : {}),
        ...(typeof entry.runInBackground === "boolean" ? { runInBackground: entry.runInBackground } : {}),
      };
    }
  }
  return { mode, allowed: names(record.allowed) ?? [], overrides };
}

/**
 * The builder's resources are built when it starts, so a reopened session gets the current skill.
 * Extensions load so a model an extension provides works as in the chat; the allowlist keeps
 * their tools out (10 §1: `read` and the builder tools only, no skills, no MCP, no subagents).
 */
function builderResources(builder: WorkflowBuilderMetadata): WorkflowSessionResources {
  return {
    meta: null,
    builder,
    resources: parseSubagentResourceSnapshot({ version: 1, tools: ["read"], loadSkills: false, loadExtensions: true, appendSystemPrompt: [BUILDER_SKILL] }),
    invalid: false,
    policy: { mode: "none", allowed: [], overrides: {} },
    workflowTools: [],
  };
}

export function readWorkflowSessionResources(entries: readonly unknown[]): WorkflowSessionResources | null {
  const meta = readWorkflowRunMetadata(entries);
  if (!meta) {
    const builder = readWorkflowBuilderMetadata(entries);
    return builder ? builderResources(builder) : null;
  }
  const snapshot = meta.resourceSnapshot as unknown;
  const resources = snapshot === undefined ? null : parseSubagentResourceSnapshot(snapshot);
  const record = (snapshot && typeof snapshot === "object" ? snapshot : {}) as Record<string, unknown>;
  const exposure = record.mcpExposure;
  const mcpServers = names(record.mcpServers);
  const selectors = names(record.extensionToolSelectors);
  const denied = names(record.disallowedExtensionToolSelectors);
  return {
    meta,
    resources,
    invalid: snapshot !== undefined && resources === null,
    policy: parseSubagentPolicy(meta.subagentPolicy),
    workflowTools: Array.isArray(meta.workflowTools) ? meta.workflowTools.filter((tool) => tool && typeof tool.name === "string" && typeof tool.workflowId === "string") : [],
    ...(mcpServers ? { mcpServers } : {}),
    ...(exposure === "direct" || exposure === "toolSearch" || exposure === "codemode" ? { mcpExposure: exposure } : {}),
    ...(selectors ? { extensionToolSelectors: selectors } : {}),
    ...(denied ? { disallowedExtensionToolSelectors: denied } : {}),
  };
}

/** The profiles a workflow agent may spawn, out of the enabled ones. */
export function allowedSubagentProfiles<T extends { name: string }>(profiles: readonly T[], policy: SubagentPolicy): T[] {
  if (policy.mode === "none") return [];
  if (policy.mode === "all") return [...profiles];
  const allowed = new Set(policy.allowed);
  return profiles.filter((profile) => allowed.has(profile.name));
}

const CONTROL_TOOLS: readonly string[] = ["Agent", "get_subagent_result", "steer_subagent"];

/**
 * A child's tool options (`subagentToolOptions()`) exclude the subagent tools; a workflow agent
 * whose node allows subagents gets them back: off the exclude list, onto an allowlist if it has one.
 */
export function workflowToolOptions<T extends { tools?: string[]; excludeTools?: string[]; noTools?: "builtin" }>(options: T, subagents: boolean | null | undefined): T {
  if (!subagents) return options;
  const excludeTools = (options.excludeTools ?? []).filter((name) => !CONTROL_TOOLS.includes(name));
  if (options.noTools === "builtin") return { ...options, excludeTools };
  return { ...options, excludeTools, tools: [...new Set([...(options.tools ?? []), ...CONTROL_TOOLS])] };
}
