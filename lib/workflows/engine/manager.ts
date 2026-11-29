// [agentic-fork] ExecutionManager: slots, queue, persistence, heartbeat and recovery
// (02-engine.md §1, §8, §10, §11). One per process; trigger starts go through it.

import { WorkflowError } from "../errors";
import type { ExecutionRepository } from "../db/executions";
import type { GlobalWorkflowSettings } from "../db/settings";
import { newId } from "../ids";
import type { NodeTypeRegistry } from "../registry";
import { effectiveSettings } from "../schema";
import type { CustomData, ExecutionEvent, ExecutionMode, ExecutionSummary, Item, WorkflowFile } from "../types";
import { runWorkflow, type RunResult, type WorkflowRunner } from "./runner";

const MANUAL_LIMIT = 3;
const HEARTBEAT_MS = 10_000;
const PROGRESS_THROTTLE_MS = 250;

export interface StartExecutionInput {
  workflow: WorkflowFile;
  mode: ExecutionMode;
  triggerNode?: string;
  triggerItems?: Item[];
  pinData?: Record<string, Item[]>;
  destinationNode?: string;
  retryOf?: string;
  parentExecutionId?: string;
  customData?: CustomData;
  /** Retry > everything else (02 §10). */
  priority?: number;
}

export interface ExecutionManagerDependencies {
  executions: ExecutionRepository;
  registry: () => NodeTypeRegistry;
  settings: () => GlobalWorkflowSettings;
  variables: () => Record<string, string>;
  environment: () => Record<string, string>;
  publish: (event: ExecutionEvent) => void;
  /** Persists staticData a run changed (trigger modes only). */
  saveStaticData?: (workflowId: string, staticData: Record<string, unknown>) => void;
  onFinished?: (summary: ExecutionSummary, result: RunResult, input: StartExecutionInput) => void;
  assertCwdAllowed?: (cwd: string) => Promise<void>;
}

interface Pending {
  executionId: string;
  input: StartExecutionInput;
  resolve: (summary: ExecutionSummary) => void;
}

interface Running {
  executionId: string;
  workflowId: string;
  mode: ExecutionMode;
  runner: WorkflowRunner;
  done: Promise<ExecutionSummary>;
}

function countsAgainstLimits(mode: ExecutionMode): boolean {
  return mode !== "manual" && mode !== "builder_test";
}

export class ExecutionManager {
  private readonly running = new Map<string, Running>();
  private readonly queue: Pending[] = [];
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private accepting = true;

  constructor(private readonly deps: ExecutionManagerDependencies) {}

  startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      try {
        this.deps.executions.heartbeat([...this.running.keys()]);
      } catch (error) {
        console.error("[workflow] heartbeat failed:", error instanceof Error ? error.message : error);
      }
    }, HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  get runningCount(): number {
    return this.running.size;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  runningIds(): string[] {
    return [...this.running.keys()];
  }

  isRunning(executionId: string): boolean {
    return this.running.has(executionId);
  }

  /** Stops accepting new starts (graceful shutdown). */
  close(): void {
    this.accepting = false;
    this.stopHeartbeat();
  }

  private slotAvailable(input: StartExecutionInput): boolean {
    const mode = input.mode;
    if (!countsAgainstLimits(mode)) {
      return [...this.running.values()].filter((run) => !countsAgainstLimits(run.mode)).length < MANUAL_LIMIT;
    }
    // Sub-workflows run in their caller's slot (02 §10).
    if (mode === "integrated" && input.parentExecutionId && this.running.has(input.parentExecutionId)) return true;
    const counted = [...this.running.values()].filter((run) => countsAgainstLimits(run.mode) && !(run.mode === "integrated"));
    if (counted.length >= this.deps.settings().maxConcurrentExecutions) return false;
    const perWorkflow = input.workflow.settings.concurrency;
    if (perWorkflow !== undefined && counted.filter((run) => run.workflowId === input.workflow.id).length >= perWorkflow) return false;
    return true;
  }

  /**
   * Creates the execution and starts it now or queues it. Resolves `done` with the final
   * summary. Throws `queue_full` when the queue is at its limit.
   */
  start(input: StartExecutionInput): { executionId: string; done: Promise<ExecutionSummary> } {
    if (!this.accepting) throw new WorkflowError("manager_unavailable", "Pi Web is shutting down");
    const settings = this.deps.settings();
    const immediate = this.slotAvailable(input);
    if (!immediate && this.queue.length >= settings.maxQueueLength) {
      throw new WorkflowError("queue_full", "The execution queue is full");
    }
    const executionId = newId();
    this.deps.executions.create({
      id: executionId,
      workflow: input.workflow,
      mode: input.mode,
      ...(input.triggerNode ? { triggerNode: input.triggerNode } : {}),
      ...(input.retryOf ? { retryOf: input.retryOf } : {}),
      ...(input.parentExecutionId ? { parentExecutionId: input.parentExecutionId } : {}),
      ...(input.triggerItems ? { triggerPayload: input.triggerItems } : {}),
      ...(input.customData ? { customData: input.customData } : {}),
    });
    let resolve!: (summary: ExecutionSummary) => void;
    const done = new Promise<ExecutionSummary>((settle) => { resolve = settle; });
    const pending: Pending = { executionId, input, resolve };
    if (immediate) {
      this.launch(pending);
    } else {
      const priority = input.priority ?? (input.mode === "retry" ? 1 : 0);
      const index = this.queue.findIndex((entry) => (entry.input.priority ?? (entry.input.mode === "retry" ? 1 : 0)) < priority);
      if (index === -1) this.queue.push(pending);
      else this.queue.splice(index, 0, pending);
      this.deps.publish({ type: "queue_changed", length: this.queue.length });
    }
    return { executionId, done };
  }

  private launch(pending: Pending): void {
    const { executionId, input } = pending;
    const settings = this.deps.settings();
    const workflowSettings = effectiveSettings(input.workflow.settings);
    const timeout = workflowSettings.executionTimeout > 0
      ? Math.min(workflowSettings.executionTimeout, settings.maxExecutionTimeout)
      : undefined;
    this.deps.executions.markRunning(executionId);
    const startedAt = new Date().toISOString();
    this.deps.publish({ type: "execution_started", executionId, workflowId: input.workflow.id, mode: input.mode, startedAt });

    let lastProgressWrite = 0;
    let progressTimer: ReturnType<typeof setTimeout> | undefined;
    let latestProgress: { runData: unknown; stack: unknown } | undefined;
    const writeProgress = () => {
      progressTimer = undefined;
      if (!latestProgress) return;
      try {
        this.deps.executions.saveProgress(executionId, latestProgress.runData as never, latestProgress.stack);
        lastProgressWrite = Date.now();
      } catch (error) {
        console.error(`[workflow] exec=${executionId} progress write failed:`, error instanceof Error ? error.message : error);
      }
    };

    const { runner, done } = runWorkflow({
      executionId,
      workflow: input.workflow,
      mode: input.mode,
      registry: this.deps.registry(),
      ...(input.triggerNode ? { startNode: input.triggerNode } : {}),
      ...(input.triggerItems ? { triggerItems: input.triggerItems } : {}),
      ...(input.pinData && input.mode === "manual" ? { pinData: input.pinData } : {}),
      ...(input.destinationNode ? { destinationNode: input.destinationNode } : {}),
      ...(input.customData ? { customData: input.customData } : {}),
      statics: {
        timezone: input.workflow.settings.timezone ?? settings.timezone,
        vars: this.deps.variables(),
        env: this.deps.environment(),
      },
      limits: {
        ...(timeout !== undefined ? { executionTimeout: timeout } : {}),
        ...(workflowSettings.budget ? { budget: workflowSettings.budget } : {}),
      },
      hooks: {
        onEvent: this.deps.publish,
        ...(this.deps.assertCwdAllowed ? { assertCwdAllowed: this.deps.assertCwdAllowed } : {}),
        onNodeFinished: workflowSettings.saveExecutionProgress
          ? ({ runData, stack, waiting }) => {
            latestProgress = { runData, stack: { stack, waiting } };
            const wait = PROGRESS_THROTTLE_MS - (Date.now() - lastProgressWrite);
            if (wait <= 0) writeProgress();
            else progressTimer ??= setTimeout(writeProgress, wait);
          }
          : undefined,
      },
    });

    const finished = done.then((result) => {
      if (progressTimer) clearTimeout(progressTimer);
      return this.complete(executionId, input, result);
    }, (error: unknown) => {
      if (progressTimer) clearTimeout(progressTimer);
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[workflow] exec=${executionId} crashed in the engine:`, error);
      return this.complete(executionId, input, {
        status: "error",
        runData: {},
        error: { name: "Error", message },
        costUsd: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        customData: {},
        stack: [],
        waiting: [],
      });
    });
    this.running.set(executionId, { executionId, workflowId: input.workflow.id, mode: input.mode, runner, done: finished });
    void finished.then(pending.resolve);
  }

  private complete(executionId: string, input: StartExecutionInput, result: RunResult): ExecutionSummary {
    const workflowSettings = effectiveSettings(input.workflow.settings);
    const keepData = input.mode === "manual"
      ? workflowSettings.saveManualExecutions
      : result.status === "success"
        ? workflowSettings.saveDataSuccessExecution === "all"
        : workflowSettings.saveDataErrorExecution === "all";
    try {
      this.deps.executions.finish(executionId, {
        status: result.status,
        runData: result.runData,
        costUsd: result.costUsd,
        tokens: result.tokens,
        ...(result.error ? { errorMessage: result.error.message } : {}),
        ...(result.error && "node" in result.error && result.error.node ? { errorNode: result.error.node } : {}),
        customData: result.customData,
        keepData,
      });
      if (input.retryOf && result.status === "success") this.deps.executions.setRetrySuccess(input.retryOf, executionId);
      if (input.mode !== "manual" && input.mode !== "builder_test") this.deps.saveStaticData?.(input.workflow.id, input.workflow.staticData);
    } catch (error) {
      console.error(`[workflow] exec=${executionId} could not be saved:`, error instanceof Error ? error.message : error);
    }
    this.running.delete(executionId);
    const summary = this.deps.executions.get(executionId)!;
    this.deps.publish({
      type: "execution_finished",
      executionId,
      workflowId: input.workflow.id,
      status: summary.status,
      stoppedAt: summary.stoppedAt ?? new Date().toISOString(),
      costUsd: summary.costUsd,
      ...(result.error ? { error: { name: result.error.name, message: result.error.message, ...(result.error.code ? { code: result.error.code } : {}) } } : {}),
    });
    try {
      this.deps.onFinished?.(summary, result, input);
    } catch (error) {
      console.error(`[workflow] exec=${executionId} finish hook failed:`, error instanceof Error ? error.message : error);
    }
    this.drain();
    return summary;
  }

  private drain(): void {
    for (let index = 0; index < this.queue.length;) {
      const pending = this.queue[index];
      if (!this.slotAvailable(pending.input)) {
        index += 1;
        continue;
      }
      this.queue.splice(index, 1);
      this.deps.publish({ type: "queue_changed", length: this.queue.length });
      this.launch(pending);
    }
  }

  /** Stop button: running → abort; queued → canceled without running. */
  stop(executionId: string): boolean {
    const run = this.running.get(executionId);
    if (run) {
      run.runner.abort(new WorkflowError("canceled", "The execution was stopped"));
      return true;
    }
    const index = this.queue.findIndex((entry) => entry.executionId === executionId);
    if (index === -1) return false;
    const [pending] = this.queue.splice(index, 1);
    this.deps.executions.finish(executionId, {
      status: "canceled",
      runData: {},
      costUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      errorMessage: "The execution was stopped before it started",
      keepData: false,
    });
    const summary = this.deps.executions.get(executionId)!;
    this.deps.publish({ type: "queue_changed", length: this.queue.length });
    this.deps.publish({ type: "execution_finished", executionId, workflowId: summary.workflowId, status: "canceled", stoppedAt: summary.stoppedAt!, costUsd: 0 });
    pending.resolve(summary);
    return true;
  }

  /** Waits for running executions up to `graceMs`, then cancels the rest. */
  async shutdown(graceMs: number): Promise<void> {
    this.close();
    for (const pending of [...this.queue]) this.stop(pending.executionId);
    const runs = [...this.running.values()];
    if (runs.length === 0) return;
    const all = Promise.all(runs.map((run) => run.done));
    const timedOut = await Promise.race([
      all.then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), graceMs).unref?.()),
    ]);
    if (timedOut) {
      for (const run of this.running.values()) run.runner.abort(new WorkflowError("canceled", "Pi Web is shutting down"));
      await Promise.race([all, new Promise((resolve) => setTimeout(resolve, 10_000).unref?.())]);
    }
  }
}
