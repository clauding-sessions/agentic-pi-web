// [agentic-fork] Pure helpers of the Node Details View: a Pi Agent's fields that override its profile, the
// parameters a preview changed, and a node's latest run.

import type { AgentCatalogEntry } from "@/lib/api/workflows";
import type { NodeRun, ParameterValue, Params, RunData, WorkflowNode } from "../types";

/** Fields of a Pi Agent with a profile that override it, with the profile's value where known (06 §13). */
const PROFILE_FIELDS: Record<string, { unset: unknown; profile: (entry: AgentCatalogEntry) => string | undefined }> = {
  model: { unset: "", profile: (entry) => entry.model },
  thinking: { unset: "", profile: (entry) => entry.thinking },
  systemPromptMode: { unset: "profile", profile: () => undefined },
  isolation: { unset: "", profile: () => undefined },
};

export function profileOverrides(node: WorkflowNode, values: Params, catalog: Map<string, AgentCatalogEntry> | undefined): Record<string, { unset: ParameterValue; profileValue?: string }> | undefined {
  if (node.type !== "pi.agent") return undefined;
  const name = typeof values.agentProfile === "string" ? values.agentProfile : "";
  if (!name) return undefined;
  const entry = catalog?.get(name);
  const out: Record<string, { unset: ParameterValue; profileValue?: string }> = {};
  for (const [field, rule] of Object.entries(PROFILE_FIELDS)) {
    const value = values[field];
    if (value === undefined || value === rule.unset || value === null) continue;
    const profileValue = entry ? rule.profile(entry) : undefined;
    out[field] = { unset: rule.unset as ParameterValue, ...(profileValue ? { profileValue } : {}) };
  }
  return Object.keys(out).length ? out : undefined;
}

/** The parameters whose value differs from before, with both values (preview NDV). */
export function changedParameters(before: Params, after: Params): { name: string; before: unknown; after: unknown }[] {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return names
    .filter((name) => JSON.stringify(before[name] ?? null) !== JSON.stringify(after[name] ?? null))
    .map((name) => ({ name, before: before[name], after: after[name] }));
}

/** A node's latest run in the run data. */
export function lastRun(runData: RunData | undefined, name: string): NodeRun | undefined {
  const runs = runData?.[name];
  return runs?.[runs.length - 1];
}
