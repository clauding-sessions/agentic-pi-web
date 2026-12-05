// Which node runs when: the start node, how many main inputs a node waits for, and the
// stack entries a finished node's output creates for its children (02-engine.md §2–§3).
import { compareByPosition, type WorkflowGraph } from "../graph.ts";
import { isSubnodeType, isTriggerType, nodePorts, type NodeTypeRegistry } from "../registry.ts";
import type { Item, NodeRunSource, WorkflowFile, WorkflowNode } from "../types.ts";
import { WorkflowError } from "../errors.ts";
import type { StackEntry, WaitingEntry } from "./run-types.ts";

/** How many main inputs `node` has; 1 for an unknown type. */
export function mainInputCount(registry: NodeTypeRegistry, node: WorkflowNode): number {
  const registered = registry.get(node.type);
  if (!registered) return 1;
  return nodePorts(registered.definition, node).inputs.filter((port) => port.type === "main").length;
}

/** The node a run starts at: the one asked for, else the first enabled trigger by position. */
export function findStartNode(workflow: WorkflowFile, graph: WorkflowGraph, registry: NodeTypeRegistry, startNode?: string): WorkflowNode {
  if (startNode) {
    const node = graph.nodes.get(startNode);
    if (!node) throw new WorkflowError("node_not_found", `Start node "${startNode}" does not exist`);
    return node;
  }
  const triggers = workflow.nodes
    .filter((node) => !node.disabled && isTriggerType(registry.get(node.type)))
    .sort(compareByPosition);
  const [trigger] = triggers;
  if (!trigger) throw new WorkflowError("no_trigger", "The workflow has no trigger to start from");
  return trigger;
}

/**
 * The entries `node`'s output starts, in position order. A child with several main inputs
 * waits in `waiting` until every connected input has data.
 */
export function scheduleChildren(
  graph: WorkflowGraph,
  registry: NodeTypeRegistry,
  waiting: WaitingEntry[],
  node: WorkflowNode,
  output: (Item[] | null)[],
  runIndex: number,
): StackEntry[] {
  const edges = graph.children.get(node.name) ?? [];
  const created: StackEntry[] = [];
  for (const edge of edges) {
    const items = output[edge.outputIndex];
    if (!items || items.length === 0) continue;
    const target = graph.nodes.get(edge.node);
    if (!target || isSubnodeType(registry.get(target.type))) continue;
    const source: NodeRunSource = { previousNode: node.name, previousNodeOutput: edge.outputIndex, previousNodeRun: runIndex };
    const inputCount = Math.max(1, mainInputCount(registry, target), edge.inputIndex + 1);
    if (inputCount === 1) {
      created.push({ node: target.name, data: { main: [items] }, source: [source] });
      continue;
    }
    // Multi-input: fill the first waiting record of this target with a free slot.
    let record = waiting.find((candidate) => candidate.node === target.name && candidate.data.main[edge.inputIndex] == null);
    if (!record) {
      record = { node: target.name, data: { main: Array(inputCount).fill(null) }, source: Array(inputCount).fill(null) };
      waiting.push(record);
    }
    record.data.main[edge.inputIndex] = items;
    record.source[edge.inputIndex] = source;
    const connectedInputs = new Set((graph.parents.get(target.name) ?? []).map((parent) => parent.inputIndex));
    const waitingRecord = record;
    const complete = [...connectedInputs].every((index) => waitingRecord.data.main[index] != null);
    if (complete) {
      waiting.splice(waiting.indexOf(record), 1);
      created.push({ node: record.node, data: record.data, source: record.source });
    }
  }
  created.sort((left, right) => compareByPosition(graph.nodes.get(left.node), graph.nodes.get(right.node)));
  return created;
}
