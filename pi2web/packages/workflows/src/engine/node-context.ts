// What a node sees while it runs (02-engine.md §4): the `ctx` of its
// `execute`, built per run from the runner's state (NodeContextHost) and the
// run's own inputs and collectors (NodeRunScope), and the resolution of
// parameter values through the expression sandbox.
import { WorkflowError } from "../errors.ts";
import type { ExpressionDataSource, ExpressionSandbox } from "../expressions/sandbox.ts";
import { compareByPosition, type WorkflowGraph } from "../graph.ts";
import type { ExecuteContext, SubNodeHandle } from "../node-types.ts";
import type { NodeLogger } from "../node-helper-types.ts";
import { getByPath, isExpressionValue, withDefaults } from "../parameters.ts";
import type { NodeTypeRegistry, RegisteredNodeType } from "../registry.ts";
import type { ConnectionType, CustomData, ExecutionEvent, Item, NodeError, NodeRunHint, Params, RunData, Usage, WorkflowFile, WorkflowNode } from "../types.ts";
import type { RunDataView } from "./run-data-view.ts";
import { formUrlOf, type RunOptions, type StackEntry, WaitSignal } from "./run-types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The runner's state a node's context reads and writes. */
export interface NodeContextHost {
  readonly workflow: WorkflowFile;
  readonly options: RunOptions;
  readonly graph: WorkflowGraph;
  readonly registry: NodeTypeRegistry;
  readonly customData: CustomData;
  /** Nodes that data from the public listener reaches (W2). */
  readonly publicReach: Set<string>;
  readonly signal: AbortSignal;
  readonly sandbox: ExpressionSandbox;
  readonly data: RunDataView;
  runData(): RunData;
  nodeContexts(): Record<string, Record<string, unknown>>;
  consoleLines(): string[];
  emit(event: ExecutionEvent): void;
  addCost(costUsd: number, tokens: Usage): void;
  logger(): NodeLogger;
}

/** One run of one node: its inputs, and where it reports hints, item errors and agent sessions. */
export interface NodeRunScope {
  node: WorkflowNode;
  registered: RegisteredNodeType;
  inputs: (Item[] | null)[];
  entry: StackEntry;
  runIndex: number;
  hints: NodeRunHint[];
  itemErrors: { itemIndex: number; error: NodeError }[];
  agentRuns: { itemIndex: number; sessionId: string }[];
}

export function resolveValue(sandbox: ExpressionSandbox, value: unknown, source: ExpressionDataSource, info: { itemIndex: number; runIndex: number; nodeVersion: number }): unknown {
  if (isExpressionValue(value)) return sandbox.evaluate(value, source, info);
  if (Array.isArray(value)) return value.map((child) => resolveValue(sandbox, child, source, info));
  if (isRecord(value)) {
    if (value.__rl === true) return resolveValue(sandbox, value.value, source, info);
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) result[key] = resolveValue(sandbox, child, source, info);
    return result;
  }
  return value;
}

// ---------------------------------------------------------------- context

/** The `ctx` a node's `execute` gets for one run: its parameters, inputs, credentials, helpers and hooks. */
export function createExecuteContext(host: NodeContextHost, scope: NodeRunScope): ExecuteContext {
  const { node, registered, inputs, entry, runIndex, hints, itemErrors, agentRuns } = scope;
  const { workflow, options } = host;
  const definition = registered.definition;
  const params = withDefaults(definition.properties, node.parameters);
  const timezone = workflow.settings.timezone ?? options.statics?.timezone ?? "UTC";
  const resolve = (value: unknown, itemIndex: number, forNode: WorkflowNode, forInputs: (Item[] | null)[], forEntry: StackEntry): unknown =>
    resolveValue(host.sandbox, value, host.data.forItem(forNode, forInputs, forEntry, itemIndex), { itemIndex, runIndex, nodeVersion: forNode.typeVersion });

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
    workflow: { id: workflow.id, name: workflow.name, active: workflow.active, timezone },
    execution: {
      id: options.executionId,
      mode: options.mode,
      ...(options.statics?.resumeUrl ? { resumeUrl: options.statics.resumeUrl, resumeFormUrl: formUrlOf(options.statics.resumeUrl) } : {}),
      customData: host.customData,
      ...(options.dryRun ? { dryRun: true as const } : {}),
    },
    runIndex,
    signal: host.signal,
    reachedByPublicInput: host.publicReach.has(node.name),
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
      if (options.hooks?.assertCwdAllowed) return options.hooks.assertCwdAllowed(cwd);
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
      if (!options.hooks?.getCredentials) throw new WorkflowError("missing_credential", `No credential "${name}" is available`);
      return (await options.hooks.getCredentials(node, name)) as T;
    },
    getSubNodes: (type: ConnectionType): SubNodeHandle[] => {
      const names = host.graph.subNodes.get(node.name)?.get(type) ?? [];
      return names
        .map((name) => host.graph.nodes.get(name))
        .filter((subNode): subNode is WorkflowNode => Boolean(subNode && !subNode.disabled))
        .sort(compareByPosition)
        .map((subNode) => {
          const subType = host.registry.get(subNode.type);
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
      const data = workflow.staticData;
      if (!isRecord(data[key])) data[key] = {};
      return data[key] as Record<string, unknown>;
    },
    sendProgress: (progress) => {
      if (progress.kind === "agent_session") agentRuns.push({ itemIndex: progress.itemIndex, sessionId: progress.sessionId });
      host.emit({ type: "node_progress", executionId: options.executionId, workflowId: workflow.id, node: node.name, runIndex, progress });
    },
    addCost: ({ costUsd, tokens }) => host.addCost(costUsd, tokens),
    reportItemError: (itemIndex, error) => {
      itemErrors.push({ itemIndex, error });
    },
    addHint: (message, type = "info") => {
      if (hints.length < 50) hints.push({ message, type });
    },
    sendWebhookResponse: (response) => options.hooks?.sendWebhookResponse?.(response) ?? false,
    putExecutionToWait: (request) => {
      throw new WaitSignal(request);
    },
    getResumeData: () => entry.resumeData,
    getNodeContext: () => (host.nodeContexts()[node.name] ??= {}),
    getNodeOutputs: () => {
      const outputs: Record<string, Item[]> = {};
      for (const [name, runs] of Object.entries(host.runData())) {
        const items = runs[runs.length - 1]?.data?.main?.[0];
        if (items) outputs[name] = items;
      }
      return outputs;
    },
    addConsoleOutput: (lines) => {
      for (const line of lines) {
        if (host.consoleLines().length >= 200) break;
        host.consoleLines().push(line.length > 2048 ? `${line.slice(0, 2048)}…` : line);
      }
    },
    executeWorkflow: async (request) => {
      if (!options.hooks?.executeWorkflow) throw new WorkflowError("invalid_parameter", "Sub-workflows cannot run here");
      return options.hooks.executeWorkflow(request, { node, signal: host.signal });
    },
    helpers: {
      prepareBinaryData: async (data, fileName, mimeType) => {
        if (options.hooks?.binary) return options.hooks.binary.write(data, { ...(fileName ? { fileName } : {}), ...(mimeType ? { mimeType } : {}) });
        const { mimeTypeOf } = await import("./binary.ts");
        return { id: `inline-${Date.now().toString(36)}`, ...(fileName ? { fileName } : {}), mimeType: mimeType || mimeTypeOf(fileName), fileSize: data.length, data: data.toString("base64") };
      },
      getBinaryDataBuffer: async (itemIndex, property, inputIndex = 0) => {
        const ref = inputs[inputIndex]?.[itemIndex]?.binary?.[property];
        if (!ref) throw new WorkflowError("invalid_parameter", `Item ${itemIndex} has no binary property "${property}"`, { itemIndex });
        if (ref.data !== undefined) return Buffer.from(ref.data, "base64");
        if (!options.hooks?.binary) throw new WorkflowError("binary_not_found", "Binary data is not available here");
        return options.hooks.binary.read(ref);
      },
      returnJsonArray: (data) => data.map((value) => (isRecord(value) ? { json: value } : { json: { value } })),
      constructExecutionMetaData: (items, { itemData }) => items.map((item) => ({ ...item, pairedItem: itemData })),
      httpRequest: async (options) => {
        if (options.credential && !definition.credentials?.some((credential) => credential.name === options.credential)) {
          throw new WorkflowError("invalid_parameter", `Node "${node.name}" did not declare credential "${options.credential}"`);
        }
        const httpHook = host.options.hooks?.httpRequest;
        if (httpHook) return httpHook(node, options, host.signal);
        if (options.credential) throw new WorkflowError("missing_credential", "Credentials are not available here");
        const { performHttpRequest } = await import("../http/request.ts");
        return performHttpRequest(options, host.signal);
      },
    },
    logger: host.logger(),
  };
  return ctx;
}
