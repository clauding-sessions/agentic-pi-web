// What happens after a run and after a restart (02 §7, §8): the error workflow, push notices,
// requeued and auto-resumed executions.

import type { ExecutionRepository } from "./db/executions.ts";
import type { AuditLog } from "./db/audit-log.ts";
import type { ExecutionManager } from "./engine/manager.ts";
import type { StartExecutionInput } from "./engine/execution-types.ts";
import type { RunResult, StackEntry, WaitingEntry } from "./engine/run-types.ts";
import type { WorkflowHost } from "./host.ts";
import { effectiveSettings } from "./schema.ts";
import type { WorkflowStore } from "./store.ts";
import type { ExecutionSummary } from "./types.ts";

export interface RecoveryDependencies {
  host: WorkflowHost;
  store: WorkflowStore;
  executions: ExecutionRepository;
  auditLog: AuditLog;
  manager: () => ExecutionManager;
}

export function createRecovery({ host, store, executions, auditLog, manager: managerOf }: RecoveryDependencies) {
  /** Error workflow (02 §7) and push notifications (01 §2.2 `notify`). */
  function onFinished(summary: ExecutionSummary, result: RunResult, input: StartExecutionInput): void {
    const automatic = input.mode !== "manual" && input.mode !== "builder_test" && input.mode !== "evaluation";
    const errorWorkflowId = input.workflow.settings.errorWorkflow;
    if (summary.status === "error" && automatic && input.mode !== "error" && input.mode !== "integrated" && errorWorkflowId) {
      startErrorWorkflow(errorWorkflowId, summary, result, input);
    }
    const notify = input.workflow.settings.notify ?? "onError";
    if (automatic && input.mode !== "integrated" && (notify === "always" || (notify === "onError" && summary.status === "error"))) {
      void host.notify?.({
        title: summary.status === "error" ? `${input.workflow.name} failed` : `${input.workflow.name} finished`,
        body: summary.errorMessage ?? summary.status,
        url: `/workflows/${encodeURIComponent(input.workflow.id)}/executions/${encodeURIComponent(summary.id)}`,
        tag: `pi-workflow:${input.workflow.id}:${summary.id}`,
      }).catch((error: unknown) => console.error("[pi2web:workflow] push failed:", error instanceof Error ? error.message : error));
    }
  }

  function startErrorWorkflow(targetId: string, summary: ExecutionSummary, result: RunResult, input: StartExecutionInput): void {
    try {
      const target = store.get(targetId);
      const trigger = target?.nodes.find((node) => !node.disabled && node.type === "pi.errorTrigger");
      if (!target || !trigger) {
        console.warn(`[pi2web:workflow] wf=${input.workflow.id} error workflow ${targetId} is missing or has no Error Trigger`);
        return;
      }
      // A link for the owner: the admin UI, which the public URL no longer serves (W1).
      const base = host.adminBaseUrl?.() ?? "";
      managerOf().start({
        workflow: structuredClone(target),
        mode: "error",
        triggerNode: trigger.name,
        triggerItems: [{
          json: {
            execution: {
              id: summary.id,
              url: `${base}/workflows/${encodeURIComponent(input.workflow.id)}/executions/${encodeURIComponent(summary.id)}`,
              retryOf: summary.retryOf ?? null,
              error: { message: result.error?.message ?? summary.errorMessage ?? "Error", ...(result.error?.node ? { node: result.error.node } : {}), ...(result.error?.code ? { code: result.error.code } : {}) },
              lastNodeExecuted: result.lastNodeExecuted ?? null,
              mode: input.mode,
            },
            workflow: { id: input.workflow.id, name: input.workflow.name },
            trigger: { node: input.triggerNode ?? null },
          },
        }],
      });
    } catch (error) {
      console.error(`[pi2web:workflow] wf=${input.workflow.id} could not start the error workflow:`, error instanceof Error ? error.message : error);
    }
  }

  /** 02 §8 steps 2, 4, 5: requeue `new`, auto-resume crashed runs that allow it, tell the owner. */
  function recover(crashedIds: readonly string[] = []): { requeued: number; resumed: number } {
    let requeued = 0;
    for (const queued of executions.queued()) {
      const data = executions.getData(queued.id);
      if (!data) continue;
      try {
        managerOf().start({
          workflow: data.workflow,
          mode: queued.mode,
          existingExecutionId: queued.id,
          ...(queued.triggerNode ? { triggerNode: queued.triggerNode } : {}),
          ...(data.triggerPayload ? { triggerItems: data.triggerPayload } : {}),
          ...(queued.customData ? { customData: queued.customData } : {}),
          ...(queued.retryOf ? { retryOf: queued.retryOf } : {}),
        });
        requeued += 1;
      } catch (error) {
        console.error(`[pi2web:workflow] exec=${queued.id} could not be requeued:`, error instanceof Error ? error.message : error);
      }
    }
    let resumed = 0;
    const withStack = new Set(executions.crashedWithStack(crashedIds));
    for (const id of crashedIds) {
      const summary = executions.get(id);
      const data = executions.getData(id);
      if (!summary || !data || !withStack.has(id)) continue;
      const options = effectiveSettings(data.workflow.settings);
      if (!options.autoResumeCrashed || !options.saveExecutionProgress) continue;
      const persisted = data.stack as { stack?: StackEntry[]; waiting?: WaitingEntry[] } | undefined;
      if (!persisted?.stack?.length && !persisted?.waiting?.length) continue;
      try {
        managerOf().start({
          workflow: data.workflow,
          mode: "retry",
          retryOf: id,
          ...(summary.triggerNode ? { triggerNode: summary.triggerNode } : {}),
          resume: { runData: data.runData, stack: persisted.stack ?? [], waiting: persisted.waiting ?? [] },
        });
        auditLog.record("execution_auto_resumed", { workflowId: summary.workflowId, executionId: id });
        resumed += 1;
      } catch (error) {
        console.error(`[pi2web:workflow] exec=${id} could not resume:`, error instanceof Error ? error.message : error);
      }
    }
    // One notice for the interrupted runs whose workflows want notifications (02 §8 step 5).
    const notified = crashedIds.map((id) => executions.get(id)).filter((summary): summary is ExecutionSummary => Boolean(summary))
      .filter((summary) => (executions.getData(summary.id)?.workflow.settings.notify ?? "onError") !== "never");
    if (notified.length) {
      void host.notify?.({
        title: `${notified.length} workflow execution${notified.length === 1 ? "" : "s"} interrupted`,
        body: `Pi2Web stopped while they ran${resumed ? `; ${resumed} resumed` : ""}.`,
        url: "/workflows/executions",
        tag: "pi-workflow:crashed",
      }).catch(() => undefined);
    }
    return { requeued, resumed };
  }

  return { onFinished, recover };
}
