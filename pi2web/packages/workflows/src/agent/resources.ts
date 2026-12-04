// The subagent policy of a workflow agent (06 §5.1, §10) as its workflow-run entry stores it.
// The server reads a session's whole entry back (@pi2web/shared/workflow-session).

export { allowedSubagentProfiles, parseSubagentPolicy } from "@pi2web/shared/workflow-session";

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
