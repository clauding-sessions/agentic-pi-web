// WorkflowRunner: executes one workflow snapshot (02-engine.md §1–§9).
// Free of Next, React and the database: persistence and events go through hooks, so the
// engine is fully unit-testable with fake nodes.

import { isRetryableError, toNodeError, WorkflowError } from "../errors.ts";
import { ExpressionSandbox, type ExpressionDataSource, type ExpressionStatics } from "../expressions/sandbox.ts";
import { buildGraph, compareByPosition, type WorkflowGraph } from "../graph.ts";
import type { ExecuteContext, NodeLogger, ResumeData, SubNodeHandle, SubWorkflowRequest, SubWorkflowResult, WaitRequest, WebhookResponse, HttpRequestOptions } from "../node-types.ts";
import { getByPath, isExpressionValue, withDefaults } from "../parameters.ts";
import { isSubnodeType, isTriggerType, nodePorts, type NodeTypeRegistry, type RegisteredNodeType } from "../registry.ts";
import type { BinaryRef, ConnectionType, CustomData, ExecutionEvent, ExecutionMode, ExecutionStatus, Item, NodeError, NodeRun, NodeRunHint, NodeRunSource, PairedItem, ParameterValue, Params, RunData, Usage, WorkflowFile, WorkflowNode } from "../types.ts";
import { publicInputReach } from "../agent/public-input.ts";

export interface StackEntry {
  node: string;
  data: { main: (Item[] | null)[] };
  source: (NodeRunSource | null)[];
  /** Set when a waiting node runs again (02 §1 waiting → running). */
  resumeData?: ResumeData;
}

/** The form page of a wait (`/form-waiting/…`, P6): the same token as the resume webhook. */
export function formUrlOf(resumeUrl: string): string {
  return resumeUrl.replace("/webhook-waiting/", "/form-waiting/");
}

/** Thrown by `ctx.putExecutionToWait()`; the runner ends the run as `waiting`. */
export class WaitSignal extends Error {
  readonly request: WaitRequest;

  constructor(request: WaitRequest) {
    super("The execution waits");
    this.request = request;
    this.name = "WaitSignal";
  }
}

export interface WaitingEntry {
  node: string;
  data: { main: (Item[] | null)[] };
  source: (NodeRunSource | null)[];
}

export interface RunnerLimits {
  maxNodeExecutions: number;
  maxRunsPerNode: number;
  maxItemsPerOutput: number;
  /** Seconds; -1 or undefined = none. */
  executionTimeout?: number;
  budget?: { maxCostUsd?: number; maxTokens?: number };
  /** How long a node may ignore an abort before the engine gives up on it. */
  abortGraceMs: number;
}

export const DEFAULT_LIMITS: RunnerLimits = {
  maxNodeExecutions: 10_000,
  maxRunsPerNode: 1_000,
  maxItemsPerOutput: 10_000,
  abortGraceMs: 10_000,
};

export interface RunnerHooks {
  onEvent?(event: ExecutionEvent): void;
  /** After every node run (persistence of progress, 02 §11). */
  onNodeFinished?(snapshot: { runData: RunData; stack: StackEntry[]; waiting: WaitingEntry[]; node: string }): void;
  getCredentials?(node: WorkflowNode, name: string): Promise<Record<string, unknown>>;
  /** `ctx.helpers.httpRequest` with the node's credential applied (P7); default: no credentials. */
  httpRequest?(node: WorkflowNode, options: HttpRequestOptions, signal: AbortSignal): Promise<unknown>;
  /** Default: the folder must exist. The manager checks Pi2Web's file allow-list. */
  assertCwdAllowed?(cwd: string): Promise<void>;
  /** Respond to Webhook (responseMode `responseNode`); false = nobody waits for it. */
  sendWebhookResponse?(response: WebhookResponse): boolean;
  /** Execute Workflow: the manager starts the target as `integrated` child. */
  executeWorkflow?(request: SubWorkflowRequest, caller: { node: WorkflowNode; signal: AbortSignal }): Promise<SubWorkflowResult>;
  /** Binary data of this execution (workflow-data/); without it binaries stay inline. */
  binary?: { write(data: Buffer, meta: { fileName?: string; mimeType?: string }): BinaryRef; read(ref: BinaryRef): Buffer };
  logger?: NodeLogger;
}

export interface RunOptions {
  executionId: string;
  workflow: WorkflowFile;
  mode: ExecutionMode;
  registry: NodeTypeRegistry;
  /** Trigger to start from; default: the first enabled trigger by canvas position. */
  startNode?: string;
  /** Items the trigger emitted; default: its manualTrigger() (manual) or one empty item. */
  triggerItems?: Item[];
  /** Pin data is honoured only in manual and builder test runs (02 §4). */
  pinData?: Record<string, Item[]>;
  statics?: Partial<Pick<ExpressionStatics, "vars" | "env" | "timezone">> & { resumeUrl?: string };
  customData?: CustomData;
  signal?: AbortSignal;
  limits?: Partial<RunnerLimits>;
  hooks?: RunnerHooks;
  /** Continue a persisted run (recovery, resume, retry): `resumeData` goes to the first stack entry. */
  resume?: { runData: RunData; stack: StackEntry[]; waiting: WaitingEntry[]; resumeData?: ResumeData; nodeContexts?: Record<string, Record<string, unknown>> };
  /** Stop after this node ran (Execute step, 02 §12). */
  destinationNode?: string;
  /** Builder test run: nodes with side effects are simulated (10 §2). */
  dryRun?: boolean;
}

export interface RunResult {
  status: Extract<ExecutionStatus, "success" | "error" | "canceled" | "waiting">;
  /** Set with status `waiting`. */
  wait?: WaitRequest;
  /** Per-node execution state (Loop Over Items), kept across waits. */
  nodeContexts?: Record<string, Record<string, unknown>>;
  runData: RunData;
  lastNodeExecuted?: string;
  error?: NodeError & { node?: string };
  costUsd: number;
  tokens: Usage;
  customData: CustomData;
  stack: StackEntry[];
  waiting: WaitingEntry[];
  /** Output items of the last executed node (Execute Workflow semantics). */
  lastNodeOutput?: Item[];
  /** Set by the manager on a webhook or form wait: the plain token of its one-time URL, never persisted. */
  resumeToken?: string;
}

const MAX_CUSTOM_DATA_KEYS = 10;

class AbortedByEngine extends Error {
  readonly reason: WorkflowError;

  constructor(reason: WorkflowError) {
    super(reason.message);
    this.reason = reason;
  }
}

function abortReason(signal: AbortSignal): WorkflowError {
  const reason: unknown = signal.reason;
  if (reason instanceof WorkflowError) return reason;
  return new WorkflowError("canceled", "The execution was canceled");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new AbortedByEngine(abortReason(signal)));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortedByEngine(abortReason(signal)));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePaired(paired: Item["pairedItem"]): PairedItem[] {
  if (paired === undefined) return [];
  return Array.isArray(paired) ? paired : [paired];
}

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

  constructor(options: RunOptions) {
    this.options = options;
    this.workflow = options.workflow;
    this.registry = options.registry;
    this.graph = buildGraph(options.workflow);
    this.publicReach = publicInputReach(options.workflow, options.registry);
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.customData = { ...(options.customData ?? {}) };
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

  private nodeType(node: WorkflowNode): RegisteredNodeType {
    const registered = this.registry.get(node.type);
    if (!registered) throw new WorkflowError("unknown_node_type", `Unknown node type "${node.type}"`);
    return registered;
  }

  private mainInputCount(node: WorkflowNode): number {
    const registered = this.registry.get(node.type);
    if (!registered) return 1;
    return nodePorts(registered.definition, node).inputs.filter((port) => port.type === "main").length;
  }

  private findStartNode(): WorkflowNode {
    if (this.options.startNode) {
      const node = this.graph.nodes.get(this.options.startNode);
      if (!node) throw new WorkflowError("node_not_found", `Start node "${this.options.startNode}" does not exist`);
      return node;
    }
    const triggers = this.workflow.nodes
      .filter((node) => !node.disabled && isTriggerType(this.registry.get(node.type)))
      .sort(compareByPosition);
    const [trigger] = triggers;
    if (!trigger) throw new WorkflowError("no_trigger", "The workflow has no trigger to start from");
    return trigger;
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
        start = this.findStartNode();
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
      const outcome = await this.executeNode(node, entry, runIndex);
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
      this.scheduleChildren(node, outcome.output, runIndex);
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
    const inputCount = Math.max(1, this.mainInputCount(node), ...parents.map((edge) => edge.inputIndex + 1));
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
    return this.resolveValue(expression, this.dataSource(node, inputs, entry, itemIndex), { itemIndex, runIndex: 0, nodeVersion: node.typeVersion });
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
      agentRuns?: { itemIndex: number; sessionId: string }[];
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

  private scheduleChildren(node: WorkflowNode, output: (Item[] | null)[], runIndex: number): void {
    const edges = this.graph.children.get(node.name) ?? [];
    const created: StackEntry[] = [];
    for (const edge of edges) {
      const items = output[edge.outputIndex];
      if (!items || items.length === 0) continue;
      const target = this.graph.nodes.get(edge.node);
      if (!target || isSubnodeType(this.registry.get(target.type))) continue;
      const source: NodeRunSource = { previousNode: node.name, previousNodeOutput: edge.outputIndex, previousNodeRun: runIndex };
      const inputCount = Math.max(1, this.mainInputCount(target), edge.inputIndex + 1);
      if (inputCount === 1) {
        created.push({ node: target.name, data: { main: [items] }, source: [source] });
        continue;
      }
      // Multi-input: fill the first waiting record of this target with a free slot.
      let record = this.waiting.find((candidate) => candidate.node === target.name && candidate.data.main[edge.inputIndex] == null);
      if (!record) {
        record = { node: target.name, data: { main: Array(inputCount).fill(null) }, source: Array(inputCount).fill(null) };
        this.waiting.push(record);
      }
      record.data.main[edge.inputIndex] = items;
      record.source[edge.inputIndex] = source;
      const connectedInputs = new Set((this.graph.parents.get(target.name) ?? []).map((parent) => parent.inputIndex));
      const waitingRecord = record;
      const complete = [...connectedInputs].every((index) => waitingRecord.data.main[index] != null);
      if (complete) {
        this.waiting.splice(this.waiting.indexOf(record), 1);
        created.push({ node: record.node, data: record.data, source: record.source });
      }
    }
    created.sort((left, right) => compareByPosition(this.graph.nodes.get(left.node), this.graph.nodes.get(right.node)));
    this.stack.unshift(...created);
  }

  // ---------------------------------------------------------------- one node

  private async executeNode(
    node: WorkflowNode,
    entry: StackEntry,
    runIndex: number,
  ): Promise<
    | { kind: "success"; output: (Item[] | null)[]; hints: NodeRunHint[]; tries: number; pinned?: boolean; disabled?: boolean; agentRuns?: { itemIndex: number; sessionId: string }[] }
    | { kind: "error"; error: NodeError; hints: NodeRunHint[]; tries: number }
    | { kind: "canceled"; reason: WorkflowError; hints: NodeRunHint[]; tries: number }
    | { kind: "wait"; request: WaitRequest; hints: NodeRunHint[]; tries: number }
  > {
    const hints: NodeRunHint[] = [];
    let registered: RegisteredNodeType;
    try {
      registered = this.nodeType(node);
    } catch (error) {
      return { kind: "error", error: toNodeError(error), hints, tries: 1 };
    }
    const definition = registered.definition;
    const isTrigger = isTriggerType(registered);

    const pinned = this.options.mode === "manual" || this.options.mode === "builder_test" ? this.options.pinData?.[node.name] : undefined;
    if (pinned) {
      hints.push({ type: "info", message: "Output is pinned" });
      return { kind: "success", output: [structuredClone(pinned)], hints, tries: 1, pinned: true };
    }

    if (node.disabled) {
      hints.push({ type: "info", message: "Node is deactivated" });
      const passthrough = (entry.data.main[0] ?? []).map((item, index) => ({ ...item, pairedItem: { item: index } }));
      return { kind: "success", output: [passthrough], hints, tries: 1, disabled: true };
    }

    if (isTrigger) {
      let items = entry.data.main[0];
      if (!items) {
        items = definition.trigger?.manualTrigger
          ? await definition.trigger.manualTrigger({
            node,
            workflow: { id: this.workflow.id, name: this.workflow.name, active: this.workflow.active, timezone: this.workflow.settings.timezone ?? "UTC" },
            getNodeParameter: <T>(name: string, fallback?: T) => (getByPath(withDefaults(definition.properties, node.parameters), name) as T | undefined) ?? (fallback as T),
            logger: this.logger(),
          })
          : [{ json: {} }];
      }
      return { kind: "success", output: [this.validateOutput([items], definition.name)[0] ?? []], hints, tries: 1 };
    }

    if (!definition.execute) {
      return { kind: "error", error: toNodeError(new WorkflowError("invalid_parameter", `"${node.type}" cannot be executed`)), hints, tries: 1 };
    }

    let inputs = entry.data.main;
    if (node.executeOnce) inputs = inputs.map((items) => (items ? items.slice(0, 1) : items));

    const maxTries = node.retryOnFail ? Math.min(Math.max(node.maxTries ?? 3, 2), 10) : 1;
    const waitBetween = Math.min(Math.max(node.waitBetweenTries ?? 1000, 0), 300_000);
    let tries = 0;
    for (;;) {
      tries += 1;
      const itemErrors: { itemIndex: number; error: NodeError }[] = [];
      const agentRuns: { itemIndex: number; sessionId: string }[] = [];
      this.consoleLines = [];
      const ctx = this.createContext(node, registered, inputs, entry, runIndex, hints, itemErrors, agentRuns);
      try {
        const simulate = this.options.dryRun && (definition.sideEffects || definition.dryRun);
        const raw = simulate
          ? definition.dryRun
            ? await this.withAbortGrace(definition.dryRun(ctx), node)
            : [(inputs[0] ?? []).map((item, index) => ({ json: { ...item.json, dryRun: true }, pairedItem: { item: index } }))]
          : await this.withAbortGrace(definition.execute(ctx), node);
        let output = this.validateOutput(raw, node.name);
        output = this.assignPairedItems(output, inputs, hints);
        output = this.applyItemErrors(node, output, itemErrors, inputs);
        if (node.alwaysOutputData && output.every((items) => !items || items.length === 0)) {
          output = [[{ json: {}, pairedItem: { item: 0 } }], ...output.slice(1)];
        }
        return { kind: "success", output, hints, tries, ...(agentRuns.length ? { agentRuns } : {}) };
      } catch (error) {
        if (error instanceof WaitSignal) return { kind: "wait", request: error.request, hints, tries };
        if (error instanceof AbortedByEngine) return { kind: "canceled", reason: error.reason, hints, tries };
        if (this.signal.aborted) return { kind: "canceled", reason: abortReason(this.signal), hints, tries };
        if (tries < maxTries && isRetryableError(error)) {
          hints.push({ type: "warning", message: `Try ${tries} failed: ${error instanceof Error ? error.message : String(error)}` });
          try {
            await sleep(waitBetween * Math.pow(2, tries - 1), this.signal);
          } catch (sleepError) {
            if (sleepError instanceof AbortedByEngine) return { kind: "canceled", reason: sleepError.reason, hints, tries };
          }
          continue;
        }
        const nodeError = toNodeError(error);
        const handled = this.handleNodeError(node, nodeError, inputs);
        if (handled) return { kind: "success", output: handled, hints, tries };
        return { kind: "error", error: nodeError, hints, tries };
      }
    }
  }

  /** Waits for a node, but no longer than the abort grace after an abort (02 §8). */
  private withAbortGrace<T>(promise: Promise<T>, node: WorkflowNode): Promise<T> {
    const signal = this.signal;
    return new Promise<T>((resolve, reject) => {
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        graceTimer = setTimeout(() => {
          this.logger().warn(`node=${node.name} did not react to the abort`);
          reject(new AbortedByEngine(abortReason(signal)));
        }, this.limits.abortGraceMs);
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          if (graceTimer) clearTimeout(graceTimer);
          signal.removeEventListener("abort", onAbort);
          if (signal.aborted) reject(new AbortedByEngine(abortReason(signal)));
          else resolve(value);
        },
        (error: unknown) => {
          if (graceTimer) clearTimeout(graceTimer);
          signal.removeEventListener("abort", onAbort);
          reject(signal.aborted ? new AbortedByEngine(abortReason(signal)) : error);
        },
      );
    });
  }

  private validateOutput(raw: unknown, nodeName: string): Item[][] {
    if (!Array.isArray(raw) || !raw.every((items) => Array.isArray(items) || items === null)) {
      throw new WorkflowError("invalid_parameter", `Node "${nodeName}" returned an invalid result: expected an array per output`);
    }
    return (raw as (unknown[] | null)[]).map((items) => {
      const list = items ?? [];
      if (list.length > this.limits.maxItemsPerOutput) {
        throw new WorkflowError("item_limit_exceeded", `Node "${nodeName}" returned ${list.length} items (limit ${this.limits.maxItemsPerOutput})`);
      }
      return list.map((item) => {
        if (!isRecord(item)) return { json: { value: item as never } };
        if (!isRecord(item.json)) {
          if ("json" in item) return { ...(item as unknown as Item), json: { value: item.json as never } };
          return { json: item as Record<string, unknown> };
        }
        return item as unknown as Item;
      });
    });
  }

  /** 02 §6: 1:1 automatic, single-output aggregation, else a hint. */
  private assignPairedItems(output: Item[][], inputs: (Item[] | null)[], hints: NodeRunHint[]): Item[][] {
    const inputItems = inputs[0] ?? [];
    const connectedInputs = inputs.filter((items) => items !== null).length;
    let missing = false;
    const result = output.map((items) => {
      const needsPairing = items.some((item) => item.pairedItem === undefined);
      if (!needsPairing) return items;
      if (connectedInputs <= 1 && items.length === inputItems.length) {
        return items.map((item, index) => (item.pairedItem === undefined ? { ...item, pairedItem: { item: index } } : item));
      }
      if (connectedInputs <= 1 && items.length === 1 && inputItems.length > 0) {
        return items.map((item) => (item.pairedItem === undefined ? { ...item, pairedItem: inputItems.map((_, index) => ({ item: index })) } : item));
      }
      if (items.length > 0) missing = true;
      return items;
    });
    if (missing) hints.push({ type: "info", message: "Some output items are not linked to input items; $('Node').item may not work after this node" });
    return result;
  }

  private errorOutputIndex(node: WorkflowNode): number {
    const registered = this.registry.get(node.type);
    if (!registered) return 0;
    return nodePorts(registered.definition, node).outputs.filter((port) => port.type === "main").length - 1;
  }

  private applyItemErrors(node: WorkflowNode, output: Item[][], itemErrors: { itemIndex: number; error: NodeError }[], inputs: (Item[] | null)[]): Item[][] {
    if (itemErrors.length === 0) return output;
    const mode = node.onError ?? "stopWorkflow";
    if (mode === "stopWorkflow") {
      const first = itemErrors[0] as { itemIndex: number; error: NodeError };
      throw new WorkflowError(first.error.code ?? "node_error", first.error.message, {
        itemIndex: first.itemIndex,
        ...(first.error.description ? { description: first.error.description } : {}),
      });
    }
    const inputItems = inputs[0] ?? [];
    const errorItems = itemErrors.map(({ itemIndex, error }) => this.errorItem(node, inputItems[itemIndex], itemIndex, error, mode));
    const result = output.map((items) => [...items]);
    if (mode === "continueRegularOutput") {
      result[0] = [...(result[0] ?? []), ...errorItems];
    } else {
      const index = this.errorOutputIndex(node);
      while (result.length <= index) result.push([]);
      result[index] = [...(result[index] ?? []), ...errorItems];
    }
    return result;
  }

  private errorItem(node: WorkflowNode, input: Item | undefined, itemIndex: number, error: NodeError, mode: string): Item {
    const itemError = { message: error.message, ...(error.description ? { description: error.description } : {}), node: node.name };
    if (mode === "continueRegularOutput") {
      return { json: { error: error.message }, error: itemError, pairedItem: { item: itemIndex } };
    }
    return { json: { ...(input?.json ?? {}), error: error.message }, error: itemError, pairedItem: { item: itemIndex } };
  }

  /** A whole-node failure under continue* (02 §7); null = stop the workflow. */
  private handleNodeError(node: WorkflowNode, error: NodeError, inputs: (Item[] | null)[]): (Item[] | null)[] | null {
    const mode = node.onError ?? "stopWorkflow";
    if (mode === "stopWorkflow" || error.code === "budget_exceeded" || error.code === "canceled") return null;
    const inputItems = inputs[0]?.length ? inputs[0] : [{ json: {} }];
    const affected = error.itemIndex !== undefined && inputItems[error.itemIndex] ? [error.itemIndex] : inputItems.map((_, index) => index);
    const errorItems = affected.map((index) => this.errorItem(node, inputItems[index], index, error, mode));
    if (mode === "continueRegularOutput") return [errorItems];
    const index = this.errorOutputIndex(node);
    const output: (Item[] | null)[] = Array.from({ length: index + 1 }, () => []);
    output[index] = errorItems;
    return output;
  }

  // ---------------------------------------------------------------- context

  private createContext(
    node: WorkflowNode,
    registered: RegisteredNodeType,
    inputs: (Item[] | null)[],
    entry: StackEntry,
    runIndex: number,
    hints: NodeRunHint[],
    itemErrors: { itemIndex: number; error: NodeError }[],
    agentRuns: { itemIndex: number; sessionId: string }[],
  ): ExecuteContext {
    const definition = registered.definition;
    const params = withDefaults(definition.properties, node.parameters);
    const timezone = this.workflow.settings.timezone ?? this.options.statics?.timezone ?? "UTC";
    const resolve = (value: unknown, itemIndex: number, forNode: WorkflowNode, forInputs: (Item[] | null)[], forEntry: StackEntry): unknown =>
      this.resolveValue(value, this.dataSource(forNode, forInputs, forEntry, itemIndex), { itemIndex, runIndex, nodeVersion: forNode.typeVersion });

    const getParameter = <T>(source: Params, forNode: WorkflowNode, name: string, itemIndex: number, fallback?: T): T => {
      const raw = name in source ? source[name] : getByPath(source, name);
      if (raw === undefined) return fallback as T;
      try {
        const value = resolve(raw, itemIndex, forNode, inputs, entry);
        return (value === undefined ? fallback : value) as T;
      } catch (error) {
        if (error instanceof WorkflowError) {
          error.itemIndex = itemIndex;
          if (!error.description) {
            (error as { description?: string }).description = `Parameter "${name}" of node "${forNode.name}"`;
          }
        }
        throw error;
      }
    };

    const ctx: ExecuteContext = {
      node,
      workflow: { id: this.workflow.id, name: this.workflow.name, active: this.workflow.active, timezone },
      execution: {
        id: this.options.executionId,
        mode: this.options.mode,
        ...(this.options.statics?.resumeUrl ? { resumeUrl: this.options.statics.resumeUrl, resumeFormUrl: formUrlOf(this.options.statics.resumeUrl) } : {}),
        customData: this.customData,
        ...(this.options.dryRun ? { dryRun: true as const } : {}),
      },
      runIndex,
      signal: this.signal,
      reachedByPublicInput: this.publicReach.has(node.name),
      getInputData: (inputIndex = 0) => inputs[inputIndex] ?? [],
      getInputCount: () => inputs.filter((items) => items !== null).length,
      getNodeParameter: <T>(name: string, itemIndex: number, fallback?: T) => getParameter<T>(params, node, name, itemIndex, fallback),
      evaluateExpression: (expression: string, itemIndex: number) => {
        try {
          return resolve(expression, itemIndex, node, inputs, entry);
        } catch (error) {
          if (error instanceof WorkflowError) error.itemIndex = itemIndex;
          throw error;
        }
      },
      assertCwdAllowed: async (cwd: string) => {
        if (this.options.hooks?.assertCwdAllowed) return this.options.hooks.assertCwdAllowed(cwd);
        const { statSync } = await import("node:fs");
        let isDirectory: boolean;
        try {
          isDirectory = statSync(cwd).isDirectory();
        } catch {
          isDirectory = false;
        }
        if (!isDirectory) throw new WorkflowError("cwd_not_allowed", `Folder "${cwd}" does not exist`);
      },
      getCredentials: async <T>(name: string) => {
        const declared = definition.credentials?.some((credential) => credential.name === name);
        if (!declared) throw new WorkflowError("invalid_parameter", `Node "${node.name}" did not declare credential "${name}"`);
        if (!this.options.hooks?.getCredentials) throw new WorkflowError("missing_credential", `No credential "${name}" is available`);
        return (await this.options.hooks.getCredentials(node, name)) as T;
      },
      getSubNodes: (type: ConnectionType): SubNodeHandle[] => {
        const names = this.graph.subNodes.get(node.name)?.get(type) ?? [];
        return names
          .map((name) => this.graph.nodes.get(name))
          .filter((subNode): subNode is WorkflowNode => Boolean(subNode && !subNode.disabled))
          .sort(compareByPosition)
          .map((subNode) => {
            const subType = this.registry.get(subNode.type);
            const subParams = subType ? withDefaults(subType.definition.properties, subNode.parameters) : subNode.parameters;
            return {
              node: subNode,
              // A sub-node's expressions see the root's current item (n8n cluster nodes).
              getParameter: <T>(name: string, itemIndex: number, fallback?: T) => {
                const raw = name in subParams ? subParams[name] : getByPath(subParams, name);
                if (raw === undefined) return fallback as T;
                const value = resolve(raw, itemIndex, node, inputs, entry);
                return (value === undefined ? fallback : value) as T;
              },
            };
          });
      },
      getStaticData: (scope) => {
        const key = scope === "global" ? "global" : `node:${node.name}`;
        const data = this.workflow.staticData;
        if (!isRecord(data[key])) data[key] = {};
        return data[key] as Record<string, unknown>;
      },
      sendProgress: (progress) => {
        if (progress.kind === "agent_session") agentRuns.push({ itemIndex: progress.itemIndex, sessionId: progress.sessionId });
        this.emit({ type: "node_progress", executionId: this.options.executionId, workflowId: this.workflow.id, node: node.name, runIndex, progress });
      },
      addCost: ({ costUsd, tokens }) => this.addCost(costUsd, tokens),
      reportItemError: (itemIndex, error) => {
        itemErrors.push({ itemIndex, error });
      },
      addHint: (message, type = "info") => {
        if (hints.length < 50) hints.push({ message, type });
      },
      sendWebhookResponse: (response) => this.options.hooks?.sendWebhookResponse?.(response) ?? false,
      putExecutionToWait: (request) => {
        throw new WaitSignal(request);
      },
      getResumeData: () => entry.resumeData,
      getNodeContext: () => (this.nodeContexts[node.name] ??= {}),
      getNodeOutputs: () => {
        const outputs: Record<string, Item[]> = {};
        for (const [name, runs] of Object.entries(this.runData)) {
          const items = runs[runs.length - 1]?.data?.main?.[0];
          if (items) outputs[name] = items;
        }
        return outputs;
      },
      addConsoleOutput: (lines) => {
        for (const line of lines) {
          if (this.consoleLines.length >= 200) break;
          this.consoleLines.push(line.length > 2048 ? `${line.slice(0, 2048)}…` : line);
        }
      },
      executeWorkflow: async (request) => {
        if (!this.options.hooks?.executeWorkflow) throw new WorkflowError("invalid_parameter", "Sub-workflows cannot run here");
        return this.options.hooks.executeWorkflow(request, { node, signal: this.signal });
      },
      helpers: {
        prepareBinaryData: async (data, fileName, mimeType) => {
          if (this.options.hooks?.binary) return this.options.hooks.binary.write(data, { ...(fileName ? { fileName } : {}), ...(mimeType ? { mimeType } : {}) });
          const { mimeTypeOf } = await import("./binary.ts");
          return { id: `inline-${Date.now().toString(36)}`, ...(fileName ? { fileName } : {}), mimeType: mimeType || mimeTypeOf(fileName), fileSize: data.length, data: data.toString("base64") };
        },
        getBinaryDataBuffer: async (itemIndex, property, inputIndex = 0) => {
          const ref = inputs[inputIndex]?.[itemIndex]?.binary?.[property];
          if (!ref) throw new WorkflowError("invalid_parameter", `Item ${itemIndex} has no binary property "${property}"`, { itemIndex });
          if (ref.data !== undefined) return Buffer.from(ref.data, "base64");
          if (!this.options.hooks?.binary) throw new WorkflowError("binary_not_found", "Binary data is not available here");
          return this.options.hooks.binary.read(ref);
        },
        returnJsonArray: (data) => data.map((value) => (isRecord(value) ? { json: value } : { json: { value } })),
        constructExecutionMetaData: (items, { itemData }) => items.map((item) => ({ ...item, pairedItem: itemData })),
        httpRequest: async (options) => {
          if (options.credential && !definition.credentials?.some((credential) => credential.name === options.credential)) {
            throw new WorkflowError("invalid_parameter", `Node "${node.name}" did not declare credential "${options.credential}"`);
          }
          if (this.options.hooks?.httpRequest) return this.options.hooks.httpRequest(node, options, this.signal);
          if (options.credential) throw new WorkflowError("missing_credential", "Credentials are not available here");
          const { performHttpRequest } = await import("../http/request.ts");
          return performHttpRequest(options, this.signal);
        },
      },
      logger: this.logger(),
    };
    return ctx;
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

  /** Resolves expressions anywhere inside a parameter value. */
  private resolveValue(value: unknown, source: ExpressionDataSource, info: { itemIndex: number; runIndex: number; nodeVersion: number }): unknown {
    if (isExpressionValue(value)) return this.sandbox.evaluate(value, source, info);
    if (Array.isArray(value)) return value.map((child) => this.resolveValue(child, source, info));
    if (isRecord(value)) {
      if (value.__rl === true) return this.resolveValue(value.value, source, info);
      const result: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value)) result[key] = this.resolveValue(child, source, info);
      return result;
    }
    return value;
  }

  // ---------------------------------------------------------------- expression data

  private nodeOutputItems(name: string, branch = 0, runIndex?: number): Item[] | undefined {
    const runs = this.runData[name];
    if (!runs?.length) return undefined;
    const run = runs[runIndex ?? runs.length - 1];
    return run?.data?.main?.[branch] ?? undefined;
  }

  /** Follows pairedItem links from an item back to `target` (02 §6). */
  private tracePairedItem(target: string, item: Item, producedBy: NodeRunSource | null, depth = 0): Item {
    if (!producedBy) throw new WorkflowError("paired_item_unavailable", `Cannot find the item of "${target}" that belongs to the current item`);
    if (producedBy.previousNode === target) return item;
    if (depth > 500) throw new WorkflowError("paired_item_unavailable", "Paired item chain is too long");
    const runs = this.runData[producedBy.previousNode];
    const run = runs?.[producedBy.previousNodeRun ?? (runs.length - 1)];
    if (!run) throw new WorkflowError("paired_item_unavailable", `"${producedBy.previousNode}" has no run data`);
    const pairs = normalizePaired(item.pairedItem);
    const candidates = pairs.length ? pairs : this.singleInputPair(run);
    if (!candidates.length) {
      throw new WorkflowError("paired_item_unavailable", `Paired item data for item from node "${producedBy.previousNode}" is unavailable`, {
        description: `Make sure "${producedBy.previousNode}" links its output items to its input items, or use $('${target}').first() / .all()`,
      });
    }
    let lastError: unknown;
    for (const pair of candidates) {
      const inputIndex = pair.input ?? 0;
      const source = run.source[inputIndex] ?? null;
      if (!source) continue;
      const parentItems = this.nodeOutputItems(source.previousNode, source.previousNodeOutput ?? 0, source.previousNodeRun);
      const parentItem = parentItems?.[pair.item];
      if (!parentItem) continue;
      try {
        return this.tracePairedItem(target, parentItem, source, depth + 1);
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) throw lastError;
    throw new WorkflowError("paired_item_unavailable", `Cannot find the item of "${target}" that belongs to the current item`);
  }

  private singleInputPair(run: NodeRun): PairedItem[] {
    const source = run.source[0];
    if (!source) return [];
    const items = this.nodeOutputItems(source.previousNode, source.previousNodeOutput ?? 0, source.previousNodeRun);
    return items?.length === 1 ? [{ item: 0 }] : [];
  }

  private dataSource(node: WorkflowNode, inputs: (Item[] | null)[], entry: StackEntry, itemIndex: number): ExpressionDataSource {
    const firstInput = Math.max(0, inputs.findIndex((items) => items !== null));
    const current = () => inputs[firstInput]?.[itemIndex];
    const requireNode = (name: string) => {
      if (!this.graph.nodes.has(name)) throw new WorkflowError("node_not_found", `Referenced node "${name}" does not exist`);
    };
    const paired = (name: string, index?: number): Item | undefined => {
      requireNode(name);
      if (!this.runData[name]?.length) {
        throw new WorkflowError("paired_item_unavailable", `Referenced node "${name}" has not been executed`, {
          description: `"${name}" must run before "${node.name}"`,
        });
      }
      const start = index === undefined ? current() : inputs[firstInput]?.[index];
      if (!start) return undefined;
      return this.tracePairedItem(name, start, entry.source[firstInput] ?? null);
    };
    return {
      currentItem: current,
      inputItems: (inputIndex) => inputs[inputIndex] ?? [],
      nodeItems: (name, branch, runIndex) => {
        requireNode(name);
        return this.nodeOutputItems(name, branch ?? 0, runIndex);
      },
      pairedItem: paired,
      isExecuted: (name) => Boolean(this.runData[name]?.length),
      params: (name) => {
        const target = name ? this.graph.nodes.get(name) : node;
        if (!target) throw new WorkflowError("node_not_found", `Referenced node "${name}" does not exist`);
        const type = this.registry.get(target.type);
        return type ? withDefaults(type.definition.properties, target.parameters) : target.parameters;
      },
      nodeContext: (name) => {
        requireNode(name);
        // A node's own keys start with "_"; the rest is public (n8n's `$('Loop').context`).
        const out: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(this.nodeContexts[name] ?? {})) {
          if (!key.startsWith("_")) out[key] = value;
        }
        return out;
      },
      prevNode: () => {
        const source = entry.source[firstInput];
        return source ? { name: source.previousNode, outputIndex: source.previousNodeOutput ?? 0, runIndex: source.previousNodeRun ?? 0 } : undefined;
      },
      agent: () => {
        const agentNode = this.nearestUpstream(node.name, "pi.agent");
        if (!agentNode) return undefined;
        try {
          return paired(agentNode)?.json;
        } catch {
          return this.nodeOutputItems(agentNode)?.[0]?.json;
        }
      },
      customDataGet: (key) => (key === undefined ? { ...this.customData } : this.customData[key]),
      customDataSet: (key, value) => {
        if (!(key in this.customData) && Object.keys(this.customData).length >= MAX_CUSTOM_DATA_KEYS) {
          throw new WorkflowError("invalid_parameter", `customData holds at most ${MAX_CUSTOM_DATA_KEYS} keys`);
        }
        this.customData[key] = value.slice(0, 255);
      },
    };
  }

  private nearestUpstream(start: string, type: string): string | undefined {
    const seen = new Set<string>([start]);
    let frontier = [start];
    while (frontier.length) {
      const next: string[] = [];
      for (const name of frontier) {
        for (const edge of this.graph.parents.get(name) ?? []) {
          if (seen.has(edge.node)) continue;
          seen.add(edge.node);
          const candidate = this.graph.nodes.get(edge.node);
          if (candidate?.type === type && this.runData[candidate.name]?.length) return candidate.name;
          next.push(edge.node);
        }
      }
      frontier = next;
    }
    return undefined;
  }
}

export function runWorkflow(options: RunOptions): { runner: WorkflowRunner; done: Promise<RunResult> } {
  const runner = new WorkflowRunner(options);
  return { runner, done: runner.run() };
}

export type { ParameterValue };
