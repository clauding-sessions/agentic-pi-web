// ExecutionManager: slots, queue, persistence, heartbeat and recovery
// (02-engine.md §1, §8, §10, §11). One per process; trigger starts go through it.

import { maskSecrets } from "../credentials/mask.ts";
import { secretStrings } from "../credentials/store.ts";
import { present, WorkflowError } from "../errors.ts";
import { createHash, randomBytes } from "node:crypto";
import type { ResumeData, SubWorkflowRequest, SubWorkflowResult, WaitRequest, WebhookResponse, HttpRequestOptions } from "../node-types.ts";
import { configuredBaseUrl } from "../triggers/urls.ts";
import type { ExecutionRepository } from "../db/executions.ts";
import type { GlobalWorkflowSettings } from "../db/settings.ts";
import { newId } from "../ids.ts";
import type { NodeTypeRegistry } from "../registry.ts";
import { checkWorkflowStructure, effectiveSettings } from "../schema.ts";
import type { BinaryRef, CustomData, ExecutionEvent, ExecutionMode, ExecutionSummary, Item, WorkflowFile, WorkflowNode } from "../types.ts";
import type { BinaryStore } from "./binary.ts";
import { runWorkflow, type RunResult, type StackEntry, type WaitingEntry, type WorkflowRunner } from "./runner.ts";

const MANUAL_LIMIT = 3;
const MAX_SUBWORKFLOW_DEPTH = 10;
const HEARTBEAT_MS = 10_000;
const PROGRESS_THROTTLE_MS = 250;
const WAIT_SWEEP_MS = 5_000;

/** What a waiting execution keeps (`waiting_state`, 02 §1); the token only as its hash. */
export interface WaitingState {
  request: WaitRequest;
  tokenHash?: string;
  nodeContexts?: Record<string, Record<string, unknown>>;
}

export function hashResumeToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The resume webhook's address (08 §8). */
export function resumeUrlFor(base: string, executionId: string, token: string): string {
  return `${base}/webhook-waiting/${encodeURIComponent(executionId)}/${token}`;
}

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
  /** Respond to Webhook answers through this (webhook responseMode `responseNode`). */
  sendWebhookResponse?: (response: WebhookResponse) => boolean;
  /** Nesting level of sub-workflow calls (0 = top level). */
  depth?: number;
  /** Values masked before anything of this execution is persisted (e.g. the webhook's credential). */
  secrets?: string[];
  /**
   * Continue from a state instead of the trigger: a resumed wait (`executionId` set, the same
   * execution), a retry or a partial run (a new execution).
   */
  /** A queued execution of an earlier process (status `new`): runs under its id (02 §8). */
  existingExecutionId?: string;
  resume?: { executionId?: string; runData: RunResult["runData"]; stack: StackEntry[]; waiting: WaitingEntry[]; resumeData?: ResumeData; nodeContexts?: Record<string, Record<string, unknown>> };
  /** Builder test run: agents and nodes with side effects only simulate (10 §2); inherited by sub-workflows. */
  dryRun?: boolean;
}

export interface ResolvedCredential {
  id: string;
  name: string;
  type: string;
  data: Record<string, unknown>;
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
  /** Decrypts a credential (`credential_decrypt_failed`, `missing_credential`). */
  resolveCredential?: (id: string) => ResolvedCredential;
  /** Saves values Pi2Web changed itself (a refreshed OAuth2 token). */
  saveCredentialData?: (id: string, data: Record<string, unknown>) => void;
  /** A saved workflow for Execute Workflow. */
  loadWorkflow?: (id: string) => WorkflowFile | undefined;
  /** Maps the caller's items onto the target trigger's input schema (Execute Workflow Trigger). */
  subWorkflowInput?: (trigger: WorkflowNode, items: Item[]) => Item[];
  /** workflow-data/ (01 §1); without it binaries stay inline. */
  binary?: BinaryStore;
}

interface Pending {
  executionId: string;
  input: StartExecutionInput;
  resolve: (summary: ExecutionSummary) => void;
  resolveResult: (result: RunResult | undefined) => void;
}

interface Running {
  executionId: string;
  workflowId: string;
  mode: ExecutionMode;
  runner: WorkflowRunner;
  done: Promise<{ summary: ExecutionSummary; result: RunResult }>;
}

function countsAgainstLimits(mode: ExecutionMode): boolean {
  return mode !== "manual" && mode !== "builder_test" && mode !== "evaluation";
}

export class ExecutionManager {
  private readonly running = new Map<string, Running>();
  private readonly queue: Pending[] = [];
  private readonly secrets = new Map<string, Set<string>>();
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private readonly resumeTokens = new Map<string, string>();
  private accepting = true;

  private readonly deps: ExecutionManagerDependencies;

  constructor(deps: ExecutionManagerDependencies) {
    this.deps = deps;
  }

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
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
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
  start(input: StartExecutionInput): { executionId: string; done: Promise<ExecutionSummary>; result: Promise<RunResult | undefined> } {
    if (!this.accepting) throw new WorkflowError("manager_unavailable", "Pi2Web is shutting down");
    const settings = this.deps.settings();
    const immediate = this.slotAvailable(input);
    if (!immediate && this.queue.length >= settings.maxQueueLength) {
      throw new WorkflowError("queue_full", "The execution queue is full");
    }
    const resumed = input.resume?.executionId ?? input.existingExecutionId;
    const executionId = resumed ?? newId();
    const secrets = new Set(input.secrets ?? []);
    this.secrets.set(executionId, secrets);
    if (!resumed) this.deps.executions.create({
      id: executionId,
      workflow: input.workflow,
      mode: input.mode,
      ...(input.triggerNode ? { triggerNode: input.triggerNode } : {}),
      ...(input.retryOf ? { retryOf: input.retryOf } : {}),
      ...(input.parentExecutionId ? { parentExecutionId: input.parentExecutionId } : {}),
      ...(input.triggerItems ? { triggerPayload: maskSecrets(input.triggerItems, secrets) } : {}),
      ...(input.customData ? { customData: input.customData } : {}),
    });
    let resolve!: (summary: ExecutionSummary) => void;
    let resolveResult!: (result: RunResult | undefined) => void;
    const done = new Promise<ExecutionSummary>((settle) => { resolve = settle; });
    const result = new Promise<RunResult | undefined>((settle) => { resolveResult = settle; });
    const pending: Pending = { executionId, input, resolve, resolveResult };
    if (immediate) {
      this.launch(pending);
    } else {
      const priority = input.priority ?? (input.mode === "retry" ? 1 : 0);
      const index = this.queue.findIndex((entry) => (entry.input.priority ?? (entry.input.mode === "retry" ? 1 : 0)) < priority);
      if (index === -1) this.queue.push(pending);
      else this.queue.splice(index, 0, pending);
      this.deps.publish({ type: "queue_changed", length: this.queue.length });
    }
    return { executionId, done, result };
  }

  private secretsOf(executionId: string): Set<string> {
    let secrets = this.secrets.get(executionId);
    if (!secrets) {
      secrets = new Set();
      this.secrets.set(executionId, secrets);
    }
    return secrets;
  }

  private credentialsHook(executionId: string, workflowId: string) {
    return async (node: WorkflowNode, name: string): Promise<Record<string, unknown>> => {
      const reference = node.credentials?.[name];
      if (!reference?.id) throw new WorkflowError("missing_credential", `Node "${node.name}" has no ${name} credential`);
      if (!this.deps.resolveCredential) throw new WorkflowError("missing_credential", "Credentials are not available");
      const credential = this.deps.resolveCredential(reference.id);
      if (credential.type !== name) throw new WorkflowError("missing_credential", `Credential "${credential.name}" is no ${name} credential`);
      for (const secret of secretStrings(credential.data)) this.secretsOf(executionId).add(secret);
      try {
        this.deps.executions.audit("credential_used", { workflowId, executionId, credentialId: credential.id, data: { node: node.name } });
      } catch {
        // auditing never fails a node
      }
      return credential.data;
    };
  }

  /** `ctx.helpers.httpRequest` (P7): the credential is applied here, its values never reach the node. */
  private httpHook(executionId: string, workflowId: string) {
    return async (node: WorkflowNode, options: HttpRequestOptions, signal: AbortSignal): Promise<unknown> => {
      const { credentialAccess } = await import("../http/credential-access.ts");
      const secrets = this.secretsOf(executionId);
      const access = credentialAccess({
        ...(this.deps.resolveCredential ? { resolveCredential: this.deps.resolveCredential } : {}),
        registry: this.deps.registry,
        save: (id, data) => this.deps.saveCredentialData?.(id, data),
        used: (credential, usedBy) => {
          for (const secret of secretStrings(credential.data)) secrets.add(secret);
          this.deps.executions.audit("credential_used", { workflowId, executionId, credentialId: credential.id, data: { node: usedBy.name } });
        },
      });
      return access.request(node, options, signal, (value) => {
        if (value.length >= 6) secrets.add(value);
      });
    };
  }

  /** Execute Workflow (05): an `integrated` child in the caller's slot, depth ≤ 10. */
  private async executeSubWorkflow(parent: { executionId: string; input: StartExecutionInput }, request: SubWorkflowRequest, signal: AbortSignal): Promise<SubWorkflowResult> {
    const depth = (parent.input.depth ?? 0) + 1;
    if (depth > MAX_SUBWORKFLOW_DEPTH) throw new WorkflowError("subworkflow_depth_exceeded", `Sub-workflows may nest ${MAX_SUBWORKFLOW_DEPTH} levels deep`);
    let workflow: WorkflowFile | undefined;
    if (request.workflowId) {
      workflow = this.deps.loadWorkflow?.(request.workflowId);
      if (!workflow) throw new WorkflowError("workflow_not_found", `Workflow "${request.workflowId}" does not exist`);
    } else if (request.workflow && typeof request.workflow === "object") {
      const candidate = { ...(request.workflow as WorkflowFile), schemaVersion: 1 as const, id: (request.workflow as WorkflowFile).id || `inline-${parent.executionId}` };
      const structural = checkWorkflowStructure(candidate);
      const [problem] = structural;
      if (problem) throw new WorkflowError("invalid_parameter", `Workflow JSON: ${problem.message}`);
      workflow = candidate;
    } else {
      throw new WorkflowError("invalid_parameter", "No workflow to execute");
    }
    if (workflow.settings.callerPolicy === "none") throw new WorkflowError("caller_not_allowed", `"${workflow.name}" may not be called by other workflows`);
    const trigger = workflow.nodes.find((node) => !node.disabled && node.type === "pi.executeWorkflowTrigger");
    if (!trigger) throw new WorkflowError("no_trigger", `"${workflow.name}" has no Execute Workflow Trigger`);
    const items = this.deps.subWorkflowInput ? this.deps.subWorkflowInput(trigger, request.items) : request.items;
    const child = this.start({
      workflow: structuredClone(workflow),
      mode: "integrated",
      triggerNode: trigger.name,
      triggerItems: items,
      parentExecutionId: parent.executionId,
      depth,
      ...(parent.input.dryRun ? { dryRun: true } : {}),
    });
    if (!request.waitForCompletion) return { executionId: child.executionId };
    const onAbort = () => this.stop(child.executionId);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const [summary, result] = await Promise.all([child.done, child.result]);
      return {
        executionId: child.executionId,
        status: summary.status,
        ...(result?.lastNodeOutput ? { items: result.lastNodeOutput } : {}),
        ...(result?.error ? { error: result.error } : {}),
      };
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  /** True while an execution of `workflowId` runs or waits in the queue. */
  isWorkflowBusy(workflowId: string): boolean {
    return [...this.running.values()].some((run) => run.workflowId === workflowId)
      || this.queue.some((entry) => entry.input.workflow.id === workflowId);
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
        const secrets = this.secretsOf(executionId);
        this.deps.executions.saveProgress(executionId, maskSecrets(latestProgress.runData, secrets) as never, maskSecrets(latestProgress.stack, secrets));
        lastProgressWrite = Date.now();
      } catch (error) {
        console.error(`[workflow] exec=${executionId} progress write failed:`, error instanceof Error ? error.message : error);
      }
    };

    // A fresh resume token per run: the URL of a wait is valid once (08 §8).
    const resumeToken = randomBytes(32).toString("base64url");
    this.resumeTokens.set(executionId, resumeToken);
    const base = configuredBaseUrl(settings.publicUrl) || `http://127.0.0.1:${process.env.P2W_PORT ?? "30141"}`;
    const binary = this.deps.binary;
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
        getCredentials: this.credentialsHook(executionId, input.workflow.id),
        httpRequest: this.httpHook(executionId, input.workflow.id),
        ...(input.sendWebhookResponse ? { sendWebhookResponse: input.sendWebhookResponse } : {}),
        executeWorkflow: (request, caller) => this.executeSubWorkflow({ executionId, input }, request, caller.signal),
        ...(binary ? { binary: { write: (data: Buffer, meta: { fileName?: string; mimeType?: string }) => binary.write(executionId, data, meta), read: (ref: BinaryRef) => binary.read(executionId, ref) } } : {}),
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
      return { summary: this.complete(executionId, input, result), result };
    }, (error: unknown) => {
      if (progressTimer) clearTimeout(progressTimer);
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[workflow] exec=${executionId} crashed in the engine:`, error);
      const result: RunResult = {
        status: "error",
        runData: {},
        error: { name: "Error", message },
        costUsd: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        customData: {},
        stack: [],
        waiting: [],
      };
      return { summary: this.complete(executionId, input, result), result };
    });
    this.running.set(executionId, { executionId, workflowId: input.workflow.id, mode: input.mode, runner, done: finished });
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
    const workflowSettings = effectiveSettings(input.workflow.settings);
    const keepData = input.mode === "evaluation"
      ? true
      : input.mode === "manual"
      ? workflowSettings.saveManualExecutions
      : result.status === "success"
        ? workflowSettings.saveDataSuccessExecution === "all"
        : workflowSettings.saveDataErrorExecution === "all";
    const secrets = this.secretsOf(executionId);
    this.secrets.delete(executionId);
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
        keepData,
      });
      if (input.retryOf && result.status === "success") this.deps.executions.setRetrySuccess(input.retryOf, executionId);
      if (input.mode !== "manual" && input.mode !== "builder_test") this.deps.saveStaticData?.(input.workflow.id, input.workflow.staticData);
    } catch (error) {
      console.error(`[workflow] exec=${executionId} could not be saved:`, error instanceof Error ? error.message : error);
    }
    this.running.delete(executionId);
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
      console.error(`[workflow] exec=${executionId} finish hook failed:`, error instanceof Error ? error.message : error);
    }
    this.drain();
    return summary;
  }

  /** running → waiting: state and token hash saved, slot freed (02 §1). */
  private parkWaiting(executionId: string, input: StartExecutionInput, result: RunResult): ExecutionSummary {
    const request = result.wait ?? { reason: "wait" };
    const token = this.resumeTokens.get(executionId);
    this.resumeTokens.delete(executionId);
    const secrets = this.secretsOf(executionId);
    if (request.webhook && token) result.resumeToken = token;
    const waitingState: WaitingState = {
      request,
      ...(request.webhook && token ? { tokenHash: hashResumeToken(token) } : {}),
      ...(result.nodeContexts ? { nodeContexts: result.nodeContexts } : {}),
    };
    try {
      this.deps.executions.setWaiting(executionId, {
        runData: maskSecrets(result.runData, secrets),
        stack: { stack: result.stack, waiting: result.waiting },
        ...(request.waitTill ? { waitTill: request.waitTill } : {}),
        waitingState,
        costUsd: result.costUsd,
        tokens: result.tokens,
        customData: result.customData,
      });
    } catch (error) {
      console.error(`[workflow] exec=${executionId} could not be parked:`, error instanceof Error ? error.message : error);
    }
    this.secrets.delete(executionId);
    this.running.delete(executionId);
    const summary = present(this.deps.executions.get(executionId), "The execution");
    this.deps.publish({ type: "execution_waiting", executionId, workflowId: input.workflow.id, ...(request.waitTill ? { waitTill: request.waitTill } : {}), reason: request.reason });
    this.drain();
    return summary;
  }

  /**
   * waiting → running (02 §1): the time came, the resume webhook was called or the UI resumed it.
   * False when the execution is not waiting (anymore) or someone else resumed it first.
   */
  resume(executionId: string, resumeData: ResumeData = {}): { done: Promise<ExecutionSummary>; result: Promise<RunResult | undefined> } | null {
    if (!this.accepting) return null;
    const summary = this.deps.executions.get(executionId);
    const data = this.deps.executions.getData(executionId);
    if (!summary || summary.status !== "waiting" || !data) return null;
    const state = data.waitingState as WaitingState | undefined;
    const persisted = data.stack as { stack?: StackEntry[]; waiting?: WaitingEntry[] } | undefined;
    if (!this.deps.executions.claimWaiting(executionId)) return null;
    const started = this.start({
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
    });
    return { done: started.done, result: started.result };
  }

  /** Resumes the execution that waits for sub-workflow `executionId` (WaitRequest.subExecution). */
  private resumeWaitingCaller(executionId: string, result: RunResult): void {
    const parentId = this.deps.executions.get(executionId)?.parentExecutionId;
    if (!parentId) return;
    const state = this.waitingState(parentId);
    if (state?.request.subExecution !== executionId) return;
    this.resume(parentId, {
      items: result.lastNodeOutput ?? [],
      subExecution: {
        executionId,
        status: result.status,
        ...(result.error ? { error: { message: result.error.message, ...("code" in result.error && typeof result.error.code === "string" ? { code: result.error.code } : {}) } } : {}),
      },
    });
  }

  /** The waiting state of an execution (the resume webhook checks the token and method). */
  waitingState(executionId: string): WaitingState | undefined {
    const summary = this.deps.executions.get(executionId);
    if (summary?.status !== "waiting") return undefined;
    return this.deps.executions.getData(executionId)?.waitingState as WaitingState | undefined;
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
        const state = this.deps.executions.getData(id)?.waitingState as WaitingState | undefined;
        // A webhook wait whose time limit ran out continues without webhook data.
        if (this.resume(id, state?.request.webhook ? { timeout: true } : {})) resumed += 1;
      }
    } catch (error) {
      console.error("[workflow] wait sweep failed:", error instanceof Error ? error.message : error);
    }
    return resumed;
  }

  private drain(): void {
    for (let index = 0; index < this.queue.length;) {
      const pending = this.queue[index];
      if (!pending) break;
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
    if (index === -1) return this.cancelWaiting(executionId);
    const [pending] = this.queue.splice(index, 1);
    if (!pending) return false;
    this.secrets.delete(executionId);
    this.deps.executions.finish(executionId, {
      status: "canceled",
      runData: {},
      costUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      errorMessage: "The execution was stopped before it started",
      keepData: false,
    });
    const summary = present(this.deps.executions.get(executionId), "The execution");
    this.deps.publish({ type: "queue_changed", length: this.queue.length });
    this.deps.publish({ type: "execution_finished", executionId, workflowId: summary.workflowId, status: "canceled", stoppedAt: summary.stoppedAt ?? new Date().toISOString(), costUsd: 0 });
    pending.resolveResult(undefined);
    pending.resolve(summary);
    return true;
  }

  /** Stop on a waiting execution: it ends `canceled` with its run data (02 §1). */
  private cancelWaiting(executionId: string): boolean {
    const data = this.deps.executions.getData(executionId);
    const summary = this.deps.executions.get(executionId);
    if (summary?.status !== "waiting" || !this.deps.executions.claimWaiting(executionId)) return false;
    // A caller that waits for a sub-workflow takes it along.
    const child = (data?.waitingState as WaitingState | undefined)?.request.subExecution;
    if (child) this.stop(child);
    this.deps.executions.finish(executionId, {
      status: "canceled",
      runData: data?.runData ?? {},
      costUsd: summary.costUsd,
      tokens: summary.tokens,
      errorMessage: "The execution was stopped while it waited",
      ...(summary.customData ? { customData: summary.customData } : {}),
      keepData: true,
    });
    const finished = present(this.deps.executions.get(executionId), "The execution");
    this.deps.publish({ type: "execution_finished", executionId, workflowId: finished.workflowId, status: "canceled", stoppedAt: finished.stoppedAt ?? new Date().toISOString(), costUsd: finished.costUsd });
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
      for (const run of this.running.values()) run.runner.abort(new WorkflowError("canceled", "Pi2Web is shutting down"));
      await Promise.race([all, new Promise((resolve) => setTimeout(resolve, 10_000).unref?.())]);
    }
  }
}
