// The subagent policy of a workflow agent (06 §5.1, §10) as its workflow-run entry stores it.
// Reading a session's whole resource snapshot back belongs to the agent driver (T9.3).

import type { SubagentPolicy } from "./meta.ts";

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
