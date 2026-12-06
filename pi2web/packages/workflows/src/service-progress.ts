// Node progress the service keeps with the execution: each agent run (06 §10) and the profile
// an agent ran with (06 §2). Recording never fails the run.

import type { AgentRunRepository } from "./db/agent-runs.ts";
import type { ExecutionRepository } from "./db/executions.ts";
import type { ExecutionEvent } from "./types.ts";

/**
 * Records what `event` reports, if anything. True when the event is consumed here (a resolved
 * profile is not published); an agent run's progress is still published.
 */
export function recordNodeProgress(event: ExecutionEvent, repositories: { executions: ExecutionRepository; agentRuns: AgentRunRepository }): boolean {
  if (event.type !== "node_progress") return false;
  const { progress } = event;
  if (progress.kind === "agent_run") {
    try {
      repositories.agentRuns.upsert({
        executionId: event.executionId,
        nodeName: event.node,
        runIndex: event.runIndex,
        itemIndex: progress.itemIndex,
        sessionId: progress.sessionId,
        sessionPath: progress.sessionPath,
        status: progress.status,
        ...(progress.provider ? { provider: progress.provider } : {}),
        ...(progress.modelId ? { modelId: progress.modelId } : {}),
        costUsd: progress.costUsd,
        tokensInput: progress.tokensInput,
        tokensOutput: progress.tokensOutput,
        startedAt: progress.startedAt,
        ...(progress.stoppedAt ? { stoppedAt: progress.stoppedAt } : {}),
      });
    } catch (error) {
      console.error("[pi2web:workflow] could not record agent run:", error instanceof Error ? error.message : error);
    }
    return false;
  }
  if (progress.kind === "resolved_profile") {
    // The profile as the agent ran it, frozen with the execution (06 §2).
    try {
      const current = repositories.executions.getData(event.executionId)?.resolvedProfiles ?? {};
      repositories.executions.setResolvedProfiles(event.executionId, { ...current, [event.node]: progress.profile });
    } catch (error) {
      console.error("[pi2web:workflow] could not record the agent profile:", error instanceof Error ? error.message : error);
    }
    return true;
  }
  return false;
}
