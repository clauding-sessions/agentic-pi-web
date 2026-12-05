// Who may run now (02 §10): the running executions, the queue in priority order, and the
// limits a start is checked against (global and per-workflow concurrency, manual runs apart).
import type { GlobalWorkflowSettings } from "../db/settings.ts";
import type { ExecutionMode, ExecutionSummary } from "../types.ts";
import type { StartExecutionInput } from "./execution-types.ts";
import type { RunResult } from "./run-types.ts";
import type { WorkflowRunner } from "./runner.ts";

/** Manual, builder and evaluation runs at once, outside the concurrency limits. */
const MANUAL_LIMIT = 3;

/** A start that waits for a slot; settled once it has run (or was stopped in the queue). */
export interface PendingExecution {
  executionId: string;
  input: StartExecutionInput;
  resolve: (summary: ExecutionSummary) => void;
  resolveResult: (result: RunResult | undefined) => void;
}

export interface RunningExecution {
  executionId: string;
  workflowId: string;
  mode: ExecutionMode;
  runner: WorkflowRunner;
  done: Promise<{ summary: ExecutionSummary; result: RunResult }>;
}

function countsAgainstLimits(mode: ExecutionMode): boolean {
  return mode !== "manual" && mode !== "builder_test" && mode !== "evaluation";
}

/** Retries go first (02 §10). */
function priorityOf(input: StartExecutionInput): number {
  return input.priority ?? (input.mode === "retry" ? 1 : 0);
}

export class ExecutionSlots {
  readonly running = new Map<string, RunningExecution>();
  readonly queue: PendingExecution[] = [];
  private readonly settings: () => GlobalWorkflowSettings;

  constructor(settings: () => GlobalWorkflowSettings) {
    this.settings = settings;
  }

  /** Whether `input` may start now. */
  available(input: StartExecutionInput): boolean {
    const mode = input.mode;
    const running = [...this.running.values()];
    if (!countsAgainstLimits(mode)) {
      return running.filter((run) => !countsAgainstLimits(run.mode)).length < MANUAL_LIMIT;
    }
    // Sub-workflows run in their caller's slot.
    if (mode === "integrated" && input.parentExecutionId && this.running.has(input.parentExecutionId)) return true;
    const counted = running.filter((run) => countsAgainstLimits(run.mode) && run.mode !== "integrated");
    if (counted.length >= this.settings().maxConcurrentExecutions) return false;
    const perWorkflow = input.workflow.settings.concurrency;
    if (perWorkflow !== undefined && counted.filter((run) => run.workflowId === input.workflow.id).length >= perWorkflow) return false;
    return true;
  }

  /** Queues behind every entry of the same or a higher priority. */
  enqueue(pending: PendingExecution): void {
    const priority = priorityOf(pending.input);
    const index = this.queue.findIndex((entry) => priorityOf(entry.input) < priority);
    if (index === -1) this.queue.push(pending);
    else this.queue.splice(index, 0, pending);
  }

  /** Takes the first queued start that has a slot now. */
  takeStartable(): PendingExecution | undefined {
    const index = this.queue.findIndex((pending) => this.available(pending.input));
    if (index === -1) return undefined;
    return this.queue.splice(index, 1)[0];
  }

  /** Takes a queued start out of the queue. */
  dequeue(executionId: string): PendingExecution | undefined {
    const index = this.queue.findIndex((entry) => entry.executionId === executionId);
    if (index === -1) return undefined;
    return this.queue.splice(index, 1)[0];
  }

  /** True while an execution of `workflowId` runs or waits in the queue. */
  isWorkflowBusy(workflowId: string): boolean {
    return [...this.running.values()].some((run) => run.workflowId === workflowId)
      || this.queue.some((entry) => entry.input.workflow.id === workflowId);
  }
}
