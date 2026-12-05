// WorkflowRunner: executes one workflow snapshot (02-engine.md §1–§9).
// Free of Next, React and the database: persistence and events go through hooks, so the
// engine is fully unit-testable with fake nodes.

import { toNodeError, WorkflowError } from "../errors.ts";
import { ExpressionSandbox } from "../expressions/sandbox.ts";
import { buildGraph, compareByPosition, type WorkflowGraph } from "../graph.ts";
import type { WaitRequest } from "../node-types.ts";
import type { NodeLogger } from "../node-helper-types.ts";
import type { NodeTypeRegistry } from "../registry.ts";
import type {
  CustomData,
  ExecutionEvent,
  Item,
  NodeError,
  NodeRun,
  NodeRunHint,
  NodeRunSource,
  ParameterValue,
  RunData,
  Usage,
  WorkflowFile,
  WorkflowNode,
} from "../types.ts";
import { publicInputReach } from "../agent/public-input.ts";
import {
  DEFAULT_LIMITS,
  formUrlOf,
  type RunnerLimits,
  type RunOptions,
  type RunResult,
  type StackEntry,
  type WaitingEntry,
} from "./run-types.ts";
import { RunDataView } from "./run-data-view.ts";
import { resolveValue } from "./node-context.ts";
import { abortReason } from "./abort.ts";
import { findStartNode, mainInputCount, scheduleChildren } from "./scheduling.ts";
import { type AgentRunRef, executeNode, type NodeExecutionHost } from "./node-execution.ts";

export class WorkflowRunner {
  private readonly options: RunOptions;
  private readonly workflow: WorkflowFile;
  private readonly registry: NodeTypeRegistry;
  private readonly graph: WorkflowGraph;
  /** Nodes that data from the public listener reaches (W2). */
  private readonly publicReach: Set<string>;
  private readonly limits: RunnerLimits;
  private readonly controller = new AbortController();
  private readonly sandbox: ExpressionSandbox;
  private readonly customData: CustomData;
  private runData: RunData = {};
  private stack: StackEntry[] = [];
  private waiting: WaitingEntry[] = [];
  private nodeContexts: Record<string, Record<string, unknown>> = {};
  private consoleLines: string[] = [];
  private nodeExecutionCount = 0;
  private costUsd = 0;
  private tokens: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  private lastNodeExecuted: string | undefined;
  private timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly data: RunDataView;
  private readonly contextHost: NodeExecutionHost;

  constructor(options: RunOptions) {
    this.options = options;
    this.workflow = options.workflow;
    this.registry = options.registry;
    this.graph = buildGraph(options.workflow);
    this.publicReach = publicInputReach(options.workflow, options.registry);
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.customData = { ...(options.customData ?? {}) };
    this.data = new RunDataView({
      graph: this.graph,
      registry: this.registry,
      customData: this.customData,
      runData: () => this.runData,
      nodeContexts: () => this.nodeContexts,
    });
    this.sandbox = new ExpressionSandbox({
      timezone: options.statics?.timezone ?? this.workflow.settings.timezone ?? "UTC",
      workflow: { id: this.workflow.id, name: this.workflow.name, active: this.workflow.active },
      execution: {
        id: options.executionId,
        mode: options.mode,
        ...(options.statics?.resumeUrl ? { resumeUrl: options.statics.resumeUrl, resumeFormUrl: formUrlOf(options.statics.resumeUrl) } : {}),
      },
      vars: options.statics?.vars ?? {},
      env: options.statics?.env ?? {},
    });
    this.contextHost = {
      workflow: this.workflow,
      options,
      graph: this.graph,
      registry: this.registry,
      customData: this.customData,
      publicReach: this.publicReach,
      signal: this.controller.signal,
      sandbox: this.sandbox,
      data: this.data,
      runData: () => this.runData,
      nodeContexts: () => this.nodeContexts,
      consoleLines: () => this.consoleLines,
      emit: (event) => this.emit(event),
      addCost: (costUsd, tokens) => this.addCost(costUsd, tokens),
      logger: () => this.logger(),
      limits: this.limits,
      resetConsole: () => {
        this.consoleLines = [];
      },
    };
    if (options.signal) {
      if (options.signal.aborted) this.controller.abort(options.signal.reason);
      else {
        const signal = options.signal;
        signal.addEventListener("abort", () => this.controller.abort(signal.reason), { once: true });
      }
    }
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  abort(reason: WorkflowError): void {
    if (!this.controller.signal.aborted) this.controller.abort(reason);
  }

  private emit(event: ExecutionEvent): void {
    this.options.hooks?.onEvent?.(event);
  }

  private logger(): NodeLogger {
    const fallback: NodeLogger = {
      debug: () => {},
      info: (message) => console.warn(`[workflow] exec=${this.options.executionId} ${message}`),
      warn: (message) => console.warn(`[workflow] exec=${this.options.executionId} ${message}`),
      error: (message) => console.error(`[workflow] exec=${this.options.executionId} ${message}`),
    };
    return this.options.hooks?.logger ?? fallback;
  }

  // ---------------------------------------------------------------- run loop

  async run(): Promise<RunResult> {
    const timeoutSeconds = this.limits.executionTimeout;
    if (timeoutSeconds !== undefined && timeoutSeconds > 0) {
      this.timeoutTimer = setTimeout(() => {
        this.abort(new WorkflowError("timeout", `The execution timed out after ${timeoutSeconds} s`));
      }, timeoutSeconds * 1000);
    }
    try {
      return await this.loop();
    } finally {
      if (this.timeoutTimer) clearTimeout(this.timeoutTimer);
    }
  }

  private finish(status: RunResult["status"], error?: RunResult["error"], wait?: WaitRequest): RunResult {
    const lastRuns = this.lastNodeExecuted ? this.runData[this.lastNodeExecuted] : undefined;
    const lastRun = lastRuns?.[lastRuns.length - 1];
    return {
      status,
      runData: this.runData,
      ...(this.lastNodeExecuted ? { lastNodeExecuted: this.lastNodeExecuted } : {}),
      ...(error ? { error } : {}),
      costUsd: this.costUsd,
      tokens: { ...this.tokens },
      customData: { ...this.customData },
      stack: this.stack,
      waiting: this.waiting,
      ...(Object.keys(this.nodeContexts).length ? { nodeContexts: this.nodeContexts } : {}),
      ...(wait ? { wait } : {}),
      ...(lastRun?.data?.main?.[0] ? { lastNodeOutput: lastRun.data.main[0] } : {}),
    };
  }

  private async loop(): Promise<RunResult> {
    if (this.options.resume) {
      this.runData = structuredClone(this.options.resume.runData);
      this.stack = structuredClone(this.options.resume.stack);
      this.waiting = structuredClone(this.options.resume.waiting);
      this.nodeContexts = structuredClone(this.options.resume.nodeContexts ?? {});
      const first = this.stack[0];
      if (first && this.options.resume.resumeData) {
        first.resumeData = this.options.resume.resumeData;
        // The waiting run is replaced by the resumed one (same run index).
        const runs = this.runData[first.node];
        if (runs?.at(-1)?.executionStatus === "waiting") runs.pop();
      }
    } else {
      let start: WorkflowNode;
      try {
        start = findStartNode(this.workflow, this.graph, this.registry, this.options.startNode);
      } catch (error) {
        return this.finish("error", toNodeError(error));
      }
      this.stack.push({
        node: start.name,
        data: { main: [this.options.triggerItems ?? null] },
        source: [null],
      });
    }

    while (this.stack.length > 0 || this.waiting.length > 0) {
      if (this.signal.aborted) return this.canceledResult();
      if (this.stack.length === 0) {
        // 02 §3.5: run waiting multi-input nodes with what they have, in canvas order.
        this.waiting.sort((left, right) => compareByPosition(this.graph.nodes.get(left.node), this.graph.nodes.get(right.node)));
        const next = this.waiting.shift();
        if (next) this.stack.push({ node: next.node, data: next.data, source: next.source });
      }
      const entry = this.stack.shift();
      if (!entry) continue;
      const node = this.graph.nodes.get(entry.node);
      if (!node) continue;

      this.nodeExecutionCount += 1;
      const runIndex = this.runData[node.name]?.length ?? 0;
      if (this.nodeExecutionCount > this.limits.maxNodeExecutions || runIndex >= this.limits.maxRunsPerNode) {
        const error = new WorkflowError("loop_limit_exceeded", `Too many node executions (limit ${this.nodeExecutionCount > this.limits.maxNodeExecutions ? this.limits.maxNodeExecutions : `${this.limits.maxRunsPerNode} runs of "${node.name}"`})`);
        this.recordRun(node, entry, runIndex, Date.now(), { executionStatus: "error", error: toNodeError(error) });
        return this.finish("error", { ...toNodeError(error), node: node.name });
      }

      const startTime = Date.now();
      this.emit({ type: "node_started", executionId: this.options.executionId, workflowId: this.workflow.id, node: node.name, runIndex, startedAt: startTime });
      const outcome = await executeNode(this.contextHost, node, entry, runIndex);
      this.lastNodeExecuted = node.name;

      if (outcome.kind === "canceled") {
        this.recordRun(node, entry, runIndex, startTime, { executionStatus: "canceled", error: toNodeError(outcome.reason), hints: outcome.hints, tries: outcome.tries });
        return this.canceledResult(node.name);
      }
      if (outcome.kind === "wait") {
        // The node runs again on resume, with the same input (02 §1).
        this.recordRun(node, entry, runIndex, startTime, { executionStatus: "waiting", hints: outcome.hints, tries: outcome.tries });
        this.stack.unshift({ node: entry.node, data: entry.data, source: entry.source });
        this.options.hooks?.onNodeFinished?.({ runData: this.runData, stack: this.stack, waiting: this.waiting, node: node.name });
        return this.finish("waiting", undefined, outcome.request);
      }
      if (outcome.kind === "error") {
        this.recordRun(node, entry, runIndex, startTime, { executionStatus: "error", error: outcome.error, hints: outcome.hints, tries: outcome.tries });
        return this.finish("error", { ...outcome.error, node: node.name });
      }
      this.recordRun(node, entry, runIndex, startTime, {
        executionStatus: "success",
        output: outcome.output,
        hints: outcome.hints,
        tries: outcome.tries,
        ...(outcome.pinned ? { pinned: true } : {}),
        ...(outcome.disabled ? { disabled: true } : {}),
        ...(outcome.agentRuns ? { agentRuns: outcome.agentRuns } : {}),
      });
      if (this.options.destinationNode === node.name) {
        this.stack = [];
        this.waiting = [];
        break;
      }
      this.stack.unshift(...scheduleChildren(this.graph, this.registry, this.waiting, node, outcome.output, runIndex));
      this.options.hooks?.onNodeFinished?.({ runData: this.runData, stack: this.stack, waiting: this.waiting, node: node.name });
    }
    if (this.signal.aborted) return this.canceledResult();
    return this.finish("success");
  }

  /**
   * Expression preview (03 §5): evaluates `expression` as if `nodeName` ran next, against the
   * editor's run data or pin data (latest run of each parent as its input).
   */
  previewExpression(nodeName: string, expression: string, runData: RunData, itemIndex = 0): unknown {
    const node = this.graph.nodes.get(nodeName);
    if (!node) throw new WorkflowError("node_not_found", `Node "${nodeName}" does not exist`);
    this.runData = structuredClone(runData);
    for (const [name, items] of Object.entries(this.options.pinData ?? {})) {
      if (!this.runData[name]?.length) this.runData[name] = [{ startTime: 0, executionTime: 0, executionStatus: "success", source: [], data: { main: [items] } }];
    }
    const parents = this.graph.parents.get(nodeName) ?? [];
    const inputCount = Math.max(1, mainInputCount(this.registry, node), ...parents.map((edge) => edge.inputIndex + 1));
    const inputs: (Item[] | null)[] = Array(inputCount).fill(null);
    const source: (NodeRunSource | null)[] = Array(inputCount).fill(null);
    for (const edge of parents) {
      const runs = this.runData[edge.node];
      if (!runs?.length || inputs[edge.inputIndex]) continue;
      const items = runs.at(-1)?.data?.main?.[edge.outputIndex];
      if (!items) continue;
      inputs[edge.inputIndex] = items;
      source[edge.inputIndex] = { previousNode: edge.node, previousNodeOutput: edge.outputIndex, previousNodeRun: runs.length - 1 };
    }
    const entry: StackEntry = { node: nodeName, data: { main: inputs }, source };
    return resolveValue(this.sandbox, expression, this.data.forItem(node, inputs, entry, itemIndex), { itemIndex, runIndex: 0, nodeVersion: node.typeVersion });
  }

  private canceledResult(node?: string): RunResult {
    const reason = abortReason(this.signal);
    // Budget ends the execution with error, everything else with canceled (02 §1).
    const status = reason.code === "budget_exceeded" ? "error" : "canceled";
    return this.finish(status, { ...toNodeError(reason), ...(node ? { node } : this.lastNodeExecuted ? { node: this.lastNodeExecuted } : {}) });
  }

  private recordRun(
    node: WorkflowNode,
    entry: StackEntry,
    runIndex: number,
    startTime: number,
    result: {
      executionStatus: NodeRun["executionStatus"];
      output?: (Item[] | null)[];
      error?: NodeError;
      hints?: NodeRunHint[];
      tries?: number;
      pinned?: boolean;
      disabled?: boolean;
      agentRuns?: AgentRunRef[];
    },
  ): void {
    const executionTime = Date.now() - startTime;
    const run: NodeRun = {
      startTime,
      executionTime,
      executionStatus: result.executionStatus,
      source: entry.source,
      ...(result.output ? { data: { main: result.output } } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...(result.hints?.length ? { hints: result.hints } : {}),
    };
    const metadata: NonNullable<NodeRun["metadata"]> = {};
    if (result.tries !== undefined && result.tries > 1) metadata.tries = result.tries;
    if (result.pinned) metadata.pinned = true;
    if (result.disabled) metadata.disabled = true;
    if (result.agentRuns?.length) metadata.agentRuns = result.agentRuns;
    if (this.consoleLines.length) metadata.console = this.consoleLines;
    this.consoleLines = [];
    if (Object.keys(metadata).length) run.metadata = metadata;
    (this.runData[node.name] ??= []).push(run);
    this.emit({
      type: "node_finished",
      executionId: this.options.executionId,
      workflowId: this.workflow.id,
      node: node.name,
      runIndex,
      status: result.executionStatus,
      itemCounts: (result.output ?? []).map((items) => items?.length ?? 0),
      executionTime,
      ...(result.error ? { error: result.error } : {}),
    });
  }

  private addCost(costUsd: number, tokens: Usage): void {
    if (Number.isFinite(costUsd)) this.costUsd += costUsd;
    this.tokens = {
      input: this.tokens.input + (tokens.input || 0),
      output: this.tokens.output + (tokens.output || 0),
      cacheRead: this.tokens.cacheRead + (tokens.cacheRead || 0),
      cacheWrite: this.tokens.cacheWrite + (tokens.cacheWrite || 0),
    };
    const budget = this.limits.budget;
    if (!budget) return;
    const totalTokens = this.tokens.input + this.tokens.output + this.tokens.cacheRead + this.tokens.cacheWrite;
    if (budget.maxCostUsd !== undefined && this.costUsd > budget.maxCostUsd) {
      this.abort(new WorkflowError("budget_exceeded", `The workflow budget of $${budget.maxCostUsd} was exceeded ($${this.costUsd.toFixed(4)})`));
    } else if (budget.maxTokens !== undefined && totalTokens > budget.maxTokens) {
      this.abort(new WorkflowError("budget_exceeded", `The workflow budget of ${budget.maxTokens} tokens was exceeded (${totalTokens})`));
    }
  }
}

export function runWorkflow(options: RunOptions): { runner: WorkflowRunner; done: Promise<RunResult> } {
  const runner = new WorkflowRunner(options);
  return { runner, done: runner.run() };
}

export type { ParameterValue };
