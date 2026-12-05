// Executing one node once it is due: pinned and disabled nodes, triggers, and the node's
// execute() with retries, item errors and the error output (02-engine.md §4–§8).
import { isRetryableError, toNodeError, WorkflowError } from "../errors.ts";
import { getByPath, withDefaults } from "../parameters.ts";
import { isTriggerType, type NodeTypeRegistry, type RegisteredNodeType } from "../registry.ts";
import type { WaitRequest } from "../node-types.ts";
import type { Item, NodeError, NodeRunHint, WorkflowNode } from "../types.ts";
import { abortReason, AbortedByEngine, type AbortGrace, sleep, withAbortGrace } from "./abort.ts";
import { createExecuteContext, type NodeContextHost } from "./node-context.ts";
import { applyItemErrors, assignPairedItems, handleNodeError, normalizeOutput } from "./node-output.ts";
import { type RunnerLimits, type StackEntry, WaitSignal } from "./run-types.ts";

/** What a node execution needs from its run, beyond what the node's context needs. */
export interface NodeExecutionHost extends NodeContextHost {
  readonly limits: RunnerLimits;
  /** Starts a fresh console capture for the next try. */
  resetConsole(): void;
}

/** Sessions an agent node started, by the item they ran for. */
export type AgentRunRef = { itemIndex: number; sessionId: string };

/** How one node execution ended. */
export type NodeOutcome =
  | { kind: "success"; output: (Item[] | null)[]; hints: NodeRunHint[]; tries: number; pinned?: boolean; disabled?: boolean; agentRuns?: AgentRunRef[] }
  | { kind: "error"; error: NodeError; hints: NodeRunHint[]; tries: number }
  | { kind: "canceled"; reason: WorkflowError; hints: NodeRunHint[]; tries: number }
  | { kind: "wait"; request: WaitRequest; hints: NodeRunHint[]; tries: number };

function nodeType(registry: NodeTypeRegistry, node: WorkflowNode): RegisteredNodeType {
  const registered = registry.get(node.type);
  if (!registered) throw new WorkflowError("unknown_node_type", `Unknown node type "${node.type}"`);
  return registered;
}

/** Runs `node` on its stack entry and reports the outcome; it never throws. */
export async function executeNode(host: NodeExecutionHost, node: WorkflowNode, entry: StackEntry, runIndex: number): Promise<NodeOutcome> {
  const hints: NodeRunHint[] = [];
  let registered: RegisteredNodeType;
  try {
    registered = nodeType(host.registry, node);
  } catch (error) {
    return { kind: "error", error: toNodeError(error), hints, tries: 1 };
  }
  const definition = registered.definition;
  const isTrigger = isTriggerType(registered);

  const pinned = host.options.mode === "manual" || host.options.mode === "builder_test" ? host.options.pinData?.[node.name] : undefined;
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
          workflow: { id: host.workflow.id, name: host.workflow.name, active: host.workflow.active, timezone: host.workflow.settings.timezone ?? "UTC" },
          getNodeParameter: <T>(name: string, fallback?: T) => (getByPath(withDefaults(definition.properties, node.parameters), name) as T | undefined) ?? (fallback as T),
          logger: host.logger(),
        })
        : [{ json: {} }];
    }
    return { kind: "success", output: [normalizeOutput([items], definition.name, host.limits.maxItemsPerOutput)[0] ?? []], hints, tries: 1 };
  }

  if (!definition.execute) {
    return { kind: "error", error: toNodeError(new WorkflowError("invalid_parameter", `"${node.type}" cannot be executed`)), hints, tries: 1 };
  }

  let inputs = entry.data.main;
  if (node.executeOnce) inputs = inputs.map((items) => (items ? items.slice(0, 1) : items));

  const maxTries = node.retryOnFail ? Math.min(Math.max(node.maxTries ?? 3, 2), 10) : 1;
  const waitBetween = Math.min(Math.max(node.waitBetweenTries ?? 1000, 0), 300_000);
  const grace: AbortGrace = {
    signal: host.signal,
    graceMs: host.limits.abortGraceMs,
    onIgnored: () => host.logger().warn(`node=${node.name} did not react to the abort`),
  };
  let tries = 0;
  for (;;) {
    tries += 1;
    const itemErrors: { itemIndex: number; error: NodeError }[] = [];
    const agentRuns: AgentRunRef[] = [];
    host.resetConsole();
    const ctx = createExecuteContext(host, { node, registered, inputs, entry, runIndex, hints, itemErrors, agentRuns });
    try {
      const simulate = host.options.dryRun && (definition.sideEffects || definition.dryRun);
      const raw = simulate
        ? definition.dryRun
          ? await withAbortGrace(definition.dryRun(ctx), grace)
          : [(inputs[0] ?? []).map((item, index) => ({ json: { ...item.json, dryRun: true }, pairedItem: { item: index } }))]
        : await withAbortGrace(definition.execute(ctx), grace);
      let output = normalizeOutput(raw, node.name, host.limits.maxItemsPerOutput);
      output = assignPairedItems(output, inputs, hints);
      output = applyItemErrors(host.registry, node, output, itemErrors, inputs);
      if (node.alwaysOutputData && output.every((items) => !items || items.length === 0)) {
        output = [[{ json: {}, pairedItem: { item: 0 } }], ...output.slice(1)];
      }
      return { kind: "success", output, hints, tries, ...(agentRuns.length ? { agentRuns } : {}) };
    } catch (error) {
      if (error instanceof WaitSignal) return { kind: "wait", request: error.request, hints, tries };
      if (error instanceof AbortedByEngine) return { kind: "canceled", reason: error.reason, hints, tries };
      if (host.signal.aborted) return { kind: "canceled", reason: abortReason(host.signal), hints, tries };
      if (tries < maxTries && isRetryableError(error)) {
        hints.push({ type: "warning", message: `Try ${tries} failed: ${error instanceof Error ? error.message : String(error)}` });
        try {
          await sleep(waitBetween * Math.pow(2, tries - 1), host.signal);
        } catch (sleepError) {
          if (sleepError instanceof AbortedByEngine) return { kind: "canceled", reason: sleepError.reason, hints, tries };
        }
        continue;
      }
      const nodeError = toNodeError(error);
      const handled = handleNodeError(host.registry, node, nodeError, inputs);
      if (handled) return { kind: "success", output: handled, hints, tries };
      return { kind: "error", error: nodeError, hints, tries };
    }
  }
}
