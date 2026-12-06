// ExecutionManager: slots, queue, persistence, heartbeat and recovery
// (02-engine.md §1, §8, §10, §11). One per process; trigger starts go through it.

import { maskSecrets } from "../credentials/mask.ts";
import { present, WorkflowError } from "../errors.ts";
import type { ResumeData } from "../node-types.ts";
import { configuredBaseUrl } from "../triggers/urls.ts";
import { newId } from "../ids.ts";
import { effectiveSettings } from "../schema.ts";
import type { BinaryRef, ExecutionSummary } from "../types.ts";
import { runWorkflow } from "./runner.ts";
import type { RunResult } from "./run-types.ts";
import { credentialsHook, httpRequestHook } from "./credential-hooks.ts";
import { ExecutionSecrets } from "./execution-secrets.ts";
import { ExecutionSlots, type PendingExecution } from "./execution-slots.ts";
import type { ExecutionManagerDependencies, StartExecutionInput, WaitingState } from "./execution-types.ts";
import { ProgressWriter } from "./progress-writer.ts";
import { newResumeToken, resumeUrlFor } from "./resume-token.ts";
import { executeSubWorkflow, type SubWorkflowHost } from "./sub-workflow.ts";
import {
  cancelWaitingExecution,
  claimResume,
  dueResumeData,
  parkExecution,
  publishCanceled,
  readWaitingState,
  waitingCaller,
} from "./waiting-executions.ts";

const HEARTBEAT_MS = 10_000;
const WAIT_SWEEP_MS = 5_000;

/** A started execution: its summary once it ends, and the engine's result (none when stopped in the queue). */
export interface StartedExecution {
  executionId: string;
  done: Promise<ExecutionSummary>;
  result: Promise<RunResult | undefined>;
}

/** Whether a finished run keeps its run data (workflow settings, 02 §11). */
function keepsData(input: StartExecutionInput, status: RunResult["status"]): boolean {
  const settings = effectiveSettings(input.workflow.settings);
  if (input.mode === "evaluation") return true;
  if (input.mode === "manual") return settings.saveManualExecutions;
  return status === "success" ? settings.saveDataSuccessExecution === "all" : settings.saveDataErrorExecution === "all";
}

/** The result of a run whose engine threw instead of finishing. */
function crashedResult(error: unknown): RunResult {
  return {
    status: "error",
    runData: {},
    error: { name: "Error", message: error instanceof Error ? error.message : String(error) },
    costUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    customData: {},
    stack: [],
    waiting: [],
  };
}

export class ExecutionManager {
  private readonly slots: ExecutionSlots;
  private readonly secrets = new ExecutionSecrets();
  private readonly resumeTokens = new Map<string, string>();
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private accepting = true;
  private readonly deps: ExecutionManagerDependencies;
  private readonly subWorkflowHost: SubWorkflowHost;

  constructor(deps: ExecutionManagerDependencies) {
    this.deps = deps;
    this.slots = new ExecutionSlots(deps.settings);
    this.subWorkflowHost = { deps, start: (input) => this.start(input), stop: (executionId) => this.stop(executionId) };
  }

  startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      try {
        this.deps.executions.heartbeat(this.runningIds());
      } catch (error) {
        console.error("[pi2web:workflow] heartbeat failed:", error instanceof Error ? error.message : error);
      }
    }, HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }

  /** Stops the heartbeat and the wait sweeper. */
  private stopTimers(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  get runningCount(): number {
    return this.slots.running.size;
  }

  get queuedCount(): number {
    return this.slots.queue.length;
  }

  runningIds(): string[] {
    return [...this.slots.running.keys()];
  }

  isRunning(executionId: string): boolean {
    return this.slots.running.has(executionId);
  }

  /** True while an execution of `workflowId` runs or waits in the queue. */
  isWorkflowBusy(workflowId: string): boolean {
    return this.slots.isWorkflowBusy(workflowId);
  }

  /** Stops accepting new starts (graceful shutdown). */
  close(): void {
    this.accepting = false;
    this.stopTimers();
  }

  /**
   * Creates the execution and starts it now or queues it. Resolves `done` with the final
   * summary. Throws `queue_full` when the queue is at its limit.
   */
  start(input: StartExecutionInput): StartedExecution {
    if (!this.accepting) throw new WorkflowError("manager_unavailable", "Pi2Web is shutting down");
    const immediate = this.slots.available(input);
    if (!immediate && this.slots.queue.length >= this.deps.settings().maxQueueLength) {
      throw new WorkflowError("queue_full", "The execution queue is full");
    }
    const resumed = input.resume?.executionId ?? input.existingExecutionId;
    const executionId = resumed ?? newId();
    this.secrets.begin(executionId, input.secrets);
    if (!resumed) this.deps.executions.create({
      id: executionId,
      workflow: input.workflow,
      mode: input.mode,
      ...(input.triggerNode ? { triggerNode: input.triggerNode } : {}),
      ...(input.retryOf ? { retryOf: input.retryOf } : {}),
      ...(input.parentExecutionId ? { parentExecutionId: input.parentExecutionId } : {}),
      ...(input.triggerItems ? { triggerPayload: this.secrets.mask(executionId, input.triggerItems) } : {}),
      ...(input.customData ? { customData: input.customData } : {}),
    });
    let resolve!: (summary: ExecutionSummary) => void;
    let resolveResult!: (result: RunResult | undefined) => void;
    const done = new Promise<ExecutionSummary>((settle) => { resolve = settle; });
    const result = new Promise<RunResult | undefined>((settle) => { resolveResult = settle; });
    const pending: PendingExecution = { executionId, input, resolve, resolveResult };
    if (immediate) {
      this.launch(pending);
    } else {
      this.slots.enqueue(pending);
      this.deps.publish({ type: "queue_changed", length: this.slots.queue.length });
    }
    return { executionId, done, result };
  }

  private launch(pending: PendingExecution): void {
    const { executionId, input } = pending;
    const settings = this.deps.settings();
    const workflowSettings = effectiveSettings(input.workflow.settings);
    const timeout = workflowSettings.executionTimeout > 0
      ? Math.min(workflowSettings.executionTimeout, settings.maxExecutionTimeout)
      : undefined;
    this.deps.executions.markRunning(executionId);
    const startedAt = new Date().toISOString();
    this.deps.publish({ type: "execution_started", executionId, workflowId: input.workflow.id, mode: input.mode, startedAt });

    const progress = new ProgressWriter(executionId, ({ runData, stack }) => {
      this.deps.executions.saveProgress(executionId, this.secrets.mask(executionId, runData), this.secrets.mask(executionId, stack));
    });
    // A fresh resume token per run: the URL of a wait is valid once (08 §8).
    const resumeToken = newResumeToken();
    this.resumeTokens.set(executionId, resumeToken);
    const base = configuredBaseUrl(settings.publicUrl);
    const binary = this.deps.binary;
    const run = { executionId, workflowId: input.workflow.id };
    const { runner, done } = runWorkflow({
      executionId,
      workflow: input.workflow,
      mode: input.mode,
      ...(input.resume ? { resume: { runData: input.resume.runData, stack: input.resume.stack, waiting: input.resume.waiting, ...(input.resume.resumeData ? { resumeData: input.resume.resumeData } : {}), ...(input.resume.nodeContexts ? { nodeContexts: input.resume.nodeContexts } : {}) } } : {}),
      registry: this.deps.registry(),
      ...(input.triggerNode ? { startNode: input.triggerNode } : {}),
      ...(input.triggerItems ? { triggerItems: input.triggerItems } : {}),
      ...(input.pinData && (input.mode === "manual" || input.mode === "builder_test") ? { pinData: input.pinData } : {}),
      ...(input.dryRun ? { dryRun: true } : {}),
      ...(input.destinationNode ? { destinationNode: input.destinationNode } : {}),
      ...(input.customData ? { customData: input.customData } : {}),
      statics: {
        resumeUrl: resumeUrlFor(base, executionId, resumeToken),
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
        getCredentials: credentialsHook(this.deps, this.secrets, run),
        httpRequest: httpRequestHook(this.deps, this.secrets, run),
        ...(input.sendWebhookResponse ? { sendWebhookResponse: input.sendWebhookResponse } : {}),
        executeWorkflow: (request, caller) => executeSubWorkflow(this.subWorkflowHost, { executionId, input }, request, caller.signal),
        ...(binary ? { binary: { write: (data: Buffer, meta: { fileName?: string; mimeType?: string }) => binary.write(executionId, data, meta), read: (ref: BinaryRef) => binary.read(executionId, ref) } } : {}),
        onNodeFinished: workflowSettings.saveExecutionProgress
          ? ({ runData, stack, waiting }) => progress.note({ runData, stack: { stack, waiting } })
          : undefined,
      },
    });

    const finished = done.then((result) => {
      progress.cancel();
      return { summary: this.complete(executionId, input, result), result };
    }, (error: unknown) => {
      progress.cancel();
      console.error(`[pi2web:workflow] exec=${executionId} crashed in the engine:`, error);
      const result = crashedResult(error);
      return { summary: this.complete(executionId, input, result), result };
    });
    this.slots.running.set(executionId, { executionId, workflowId: input.workflow.id, mode: input.mode, runner, done: finished });
    void finished.then(({ summary, result }) => {
      pending.resolveResult(result);
      pending.resolve(summary);
    });
  }


  private complete(executionId: string, input: StartExecutionInput, result: RunResult): ExecutionSummary {
    if (result.status === "waiting") return this.parkWaiting(executionId, input, result);
    // A sub-workflow that had parked its caller ends: the caller goes on with its result.
    queueMicrotask(() => this.resumeWaitingCaller(executionId, result));
    this.resumeTokens.delete(executionId);
    const secrets = this.secrets.of(executionId);
    this.secrets.forget(executionId);
    if (secrets.size) {
      result.runData = maskSecrets(result.runData, secrets);
      if (result.error) result.error = maskSecrets(result.error, secrets);
      if (result.lastNodeOutput) result.lastNodeOutput = maskSecrets(result.lastNodeOutput, secrets);
    }
    try {
      this.deps.executions.finish(executionId, {
        status: result.status,
        runData: result.runData,
        costUsd: result.costUsd,
        tokens: result.tokens,
        ...(result.error ? { errorMessage: result.error.message } : {}),
        ...(result.error && "node" in result.error && result.error.node ? { errorNode: result.error.node } : {}),
        customData: result.customData,
        keepData: keepsData(input, result.status),
      });
      if (input.retryOf && result.status === "success") this.deps.executions.setRetrySuccess(input.retryOf, executionId);
      if (input.mode !== "manual" && input.mode !== "builder_test") this.deps.saveStaticData?.(input.workflow.id, input.workflow.staticData);
    } catch (error) {
      console.error(`[pi2web:workflow] exec=${executionId} could not be saved:`, error instanceof Error ? error.message : error);
    }
    this.slots.running.delete(executionId);
    const summary = present(this.deps.executions.get(executionId), "The execution");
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
      console.error(`[pi2web:workflow] exec=${executionId} finish hook failed:`, error instanceof Error ? error.message : error);
    }
    this.drain();
    return summary;
  }

  /** running → waiting: state and token hash saved, slot freed (02 §1). */
  private parkWaiting(executionId: string, input: StartExecutionInput, result: RunResult): ExecutionSummary {
    const token = this.resumeTokens.get(executionId);
    this.resumeTokens.delete(executionId);
    const request = parkExecution(this.deps.executions, executionId, result, token, (value) => this.secrets.mask(executionId, value));
    this.secrets.forget(executionId);
    this.slots.running.delete(executionId);
    const summary = present(this.deps.executions.get(executionId), "The execution");
    this.deps.publish({ type: "execution_waiting", executionId, workflowId: input.workflow.id, ...(request.waitTill ? { waitTill: request.waitTill } : {}), reason: request.reason });
    this.drain();
    return summary;
  }

  /**
   * waiting → running (02 §1): the time came, the resume webhook was called or the UI resumed it.
   * Null when the execution is not waiting (anymore) or someone else resumed it first.
   */
  resume(executionId: string, resumeData: ResumeData = {}): Omit<StartedExecution, "executionId"> | null {
    if (!this.accepting) return null;
    const input = claimResume(this.deps.executions, executionId, resumeData);
    if (!input) return null;
    const started = this.start(input);
    return { done: started.done, result: started.result };
  }

  /** Resumes the execution that waits for sub-workflow `executionId` (WaitRequest.subExecution). */
  private resumeWaitingCaller(executionId: string, result: RunResult): void {
    const caller = waitingCaller(this.deps.executions, executionId, result);
    if (caller) this.resume(caller.parentId, caller.resumeData);
  }

  /** The waiting state of an execution (the resume webhook checks the token and method). */
  waitingState(executionId: string): WaitingState | undefined {
    return readWaitingState(this.deps.executions, executionId);
  }

  /** Resumes waits whose time came, every few seconds; survives restarts (the state is in the DB). */
  startWaitSweeper(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.sweepWaiting(), WAIT_SWEEP_MS);
    this.sweepTimer.unref?.();
    this.sweepWaiting();
  }

  sweepWaiting(now = new Date()): number {
    let resumed = 0;
    try {
      for (const id of this.deps.executions.dueWaiting(now.toISOString())) {
        if (this.resume(id, dueResumeData(this.deps.executions, id))) resumed += 1;
      }
    } catch (error) {
      console.error("[pi2web:workflow] wait sweep failed:", error instanceof Error ? error.message : error);
    }
    return resumed;
  }

  private drain(): void {
    for (let pending = this.slots.takeStartable(); pending; pending = this.slots.takeStartable()) {
      this.deps.publish({ type: "queue_changed", length: this.slots.queue.length });
      this.launch(pending);
    }
  }

  /** Stop button: running → abort; queued → canceled without running; waiting → canceled. */
  stop(executionId: string): boolean {
    const run = this.slots.running.get(executionId);
    if (run) {
      run.runner.abort(new WorkflowError("canceled", "The execution was stopped"));
      return true;
    }
    const pending = this.slots.dequeue(executionId);
    if (!pending) return cancelWaitingExecution(this.deps.executions, this.deps.publish, executionId, (child) => this.stop(child));
    this.secrets.forget(executionId);
    this.deps.executions.finish(executionId, {
      status: "canceled",
      runData: {},
      costUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      errorMessage: "The execution was stopped before it started",
      keepData: false,
    });
    this.deps.publish({ type: "queue_changed", length: this.slots.queue.length });
    const summary = publishCanceled(this.deps.executions, this.deps.publish, executionId);
    pending.resolveResult(undefined);
    pending.resolve(summary);
    return true;
  }

  /** Waits for running executions up to `graceMs`, then cancels the rest. */
  async shutdown(graceMs: number): Promise<void> {
    this.close();
    for (const pending of [...this.slots.queue]) this.stop(pending.executionId);
    const runs = [...this.slots.running.values()];
    if (runs.length === 0) return;
    const all = Promise.all(runs.map((run) => run.done));
    const timedOut = await Promise.race([
      all.then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), graceMs).unref?.()),
    ]);
    if (timedOut) {
      for (const run of this.slots.running.values()) run.runner.abort(new WorkflowError("canceled", "Pi2Web is shutting down"));
      await Promise.race([all, new Promise((resolve) => setTimeout(resolve, 10_000).unref?.())]);
    }
  }
}
