// The hash a persistent agent session is opened with: it continues only while the plan's resources
// stay the same (06 §3, keepSessionOnConfigChange).

import { createHash } from "node:crypto";
import type { AgentPlan } from "./plan.ts";

export function planHash(plan: Pick<AgentPlan, "resourceSnapshot" | "toolNames" | "model" | "subagentPolicy" | "workflowTools">): string {
  const { resourceSnapshot, toolNames, model, subagentPolicy, workflowTools } = plan;
  return createHash("sha256").update(JSON.stringify({ resourceSnapshot, toolNames, model, subagentPolicy, workflowTools })).digest("hex").slice(0, 16);
}
