// Waiting executions in the database (02 §1): parking a run, reading its waiting state,
// claiming it to resume, and canceling a wait. The manager decides when; these say how.
import type { ExecutionRepository } from "../db/executions.ts";
import { present } from "../errors.ts";
import type { ResumeData } from "../node-types.ts";
import type { ExecutionEvent, ExecutionSummary } from "../types.ts";
import type { StartExecutionInput, WaitingState } from "./execution-types.ts";
import { hashResumeToken } from "./resume-token.ts";
import type { RunResult, StackEntry, WaitingEntry } from "./run-types.ts";

/** The waiting state of an execution that waits; undefined for any other. */
export function readWaitingState(executions: ExecutionRepository, executionId: string): WaitingState | undefined {
  const summary = executions.get(executionId);
  if (summary?.status !== "waiting") return undefined;
  return executions.getData(executionId)?.waitingState as WaitingState | undefined;
}

/**
 * running → waiting: the state and the token's hash saved, run data masked. `token` is the
 * run's resume token; a webhook wait hands it out once through `result.resumeToken`.
 */
export function parkExecution(
  executions: ExecutionRepository,
  executionId: string,
  result: RunResult,
  token: string | undefined,
  mask: <T>(value: T) => T,
): WaitingState["request"] {
  const request = result.wait ?? { reason: "wait" };
  if (request.webhook && token) result.resumeToken = token;
  const waitingState: WaitingState = {
    request,
    ...(request.webhook && token ? { tokenHash: hashResumeToken(token) } : {}),
    ...(result.nodeContexts ? { nodeContexts: result.nodeContexts } : {}),
  };
  try {
    executions.setWaiting(executionId, {
      runData: mask(result.runData),
      stack: { stack: result.stack, waiting: result.waiting },
      ...(request.waitTill ? { waitTill: request.waitTill } : {}),
      waitingState,
      costUsd: result.costUsd,
      tokens: result.tokens,
      customData: result.customData,
    });
  } catch (error) {
    console.error(`[pi2web:workflow] exec=${executionId} could not be parked:`, error instanceof Error ? error.message : error);
  }
  return request;
}

/**
 * Claims a waiting execution and answers the start that continues it; null when it does not
 * wait (anymore) or another process claimed it first.
 */
export function claimResume(executions: ExecutionRepository, executionId: string, resumeData: ResumeData): StartExecutionInput | null {
  const summary = executions.get(executionId);
  const data = executions.getData(executionId);
  if (!summary || summary.status !== "waiting" || !data) return null;
  const state = data.waitingState as WaitingState | undefined;
  const persisted = data.stack as { stack?: StackEntry[]; waiting?: WaitingEntry[] } | undefined;
  if (!executions.claimWaiting(executionId)) return null;
  return {
    workflow: data.workflow,
    mode: summary.mode,
    ...(summary.triggerNode ? { triggerNode: summary.triggerNode } : {}),
    ...(summary.customData ? { customData: summary.customData } : {}),
    resume: {
      executionId,
      runData: data.runData,
      stack: persisted?.stack ?? [],
      waiting: persisted?.waiting ?? [],
      resumeData,
      ...(state?.nodeContexts ? { nodeContexts: state.nodeContexts } : {}),
    },
  };
}

/** The resume data of a wait whose time came: a webhook wait continues without webhook data. */
export function dueResumeData(executions: ExecutionRepository, executionId: string): ResumeData {
  const state = executions.getData(executionId)?.waitingState as WaitingState | undefined;
  return state?.request.webhook ? { timeout: true } : {};
}

/** The caller that waits for sub-workflow `executionId`, and what it continues with. */
export function waitingCaller(executions: ExecutionRepository, executionId: string, result: RunResult): { parentId: string; resumeData: ResumeData } | undefined {
  const parentId = executions.get(executionId)?.parentExecutionId;
  if (!parentId) return undefined;
  if (readWaitingState(executions, parentId)?.request.subExecution !== executionId) return undefined;
  return {
    parentId,
    resumeData: {
      items: result.lastNodeOutput ?? [],
      subExecution: {
        executionId,
        status: result.status,
        ...(result.error ? { error: { message: result.error.message, ...("code" in result.error && typeof result.error.code === "string" ? { code: result.error.code } : {}) } } : {}),
      },
    },
  };
}

/**
 * Stop on a waiting execution: it ends `canceled` with its run data. A sub-workflow it waits
 * for is stopped along (`stopChild`). False when it does not wait or was claimed meanwhile.
 */
export function cancelWaitingExecution(
  executions: ExecutionRepository,
  publish: (event: ExecutionEvent) => void,
  executionId: string,
  stopChild: (executionId: string) => void,
): boolean {
  const data = executions.getData(executionId);
  const summary = executions.get(executionId);
  if (summary?.status !== "waiting" || !executions.claimWaiting(executionId)) return false;
  const child = (data?.waitingState as WaitingState | undefined)?.request.subExecution;
  if (child) stopChild(child);
  executions.finish(executionId, {
    status: "canceled",
    runData: data?.runData ?? {},
    costUsd: summary.costUsd,
    tokens: summary.tokens,
    errorMessage: "The execution was stopped while it waited",
    ...(summary.customData ? { customData: summary.customData } : {}),
    keepData: true,
  });
  publishCanceled(executions, publish, executionId);
  return true;
}

/** Announces a run that ended `canceled` without running further. */
export function publishCanceled(executions: ExecutionRepository, publish: (event: ExecutionEvent) => void, executionId: string): ExecutionSummary {
  const summary = present(executions.get(executionId), "The execution");
  publish({ type: "execution_finished", executionId, workflowId: summary.workflowId, status: "canceled", stoppedAt: summary.stoppedAt ?? new Date().toISOString(), costUsd: summary.costUsd });
  return summary;
}
