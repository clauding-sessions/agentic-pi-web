// What a node returned, made into the run's data (02-engine.md §6, §7): the
// output checked and normalized to items, linked to its input items
// (pairedItem), and item errors applied the way the node's onError says.
import { WorkflowError } from "../errors.ts";
import { nodePorts, type NodeTypeRegistry } from "../registry.ts";
import type { Item, NodeError, NodeRunHint, WorkflowNode } from "../types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The node's result as one item list per output; a value that is not an item becomes `{ json }`. */
export function normalizeOutput(raw: unknown, nodeName: string, maxItemsPerOutput: number): Item[][] {
  if (!Array.isArray(raw) || !raw.every((items) => Array.isArray(items) || items === null)) {
    throw new WorkflowError("invalid_parameter", `Node "${nodeName}" returned an invalid result: expected an array per output`);
  }
  return (raw as (unknown[] | null)[]).map((items) => {
    const list = items ?? [];
    if (list.length > maxItemsPerOutput) {
      throw new WorkflowError("item_limit_exceeded", `Node "${nodeName}" returned ${list.length} items (limit ${maxItemsPerOutput})`);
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
export function assignPairedItems(output: Item[][], inputs: (Item[] | null)[], hints: NodeRunHint[]): Item[][] {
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

function errorOutputIndex(registry: NodeTypeRegistry, node: WorkflowNode): number {
  const registered = registry.get(node.type);
  if (!registered) return 0;
  return nodePorts(registered.definition, node).outputs.filter((port) => port.type === "main").length - 1;
}

export function applyItemErrors(registry: NodeTypeRegistry, node: WorkflowNode, output: Item[][], itemErrors: { itemIndex: number; error: NodeError }[], inputs: (Item[] | null)[]): Item[][] {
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
  const errorItems = itemErrors.map(({ itemIndex, error }) => errorItem(node, inputItems[itemIndex], itemIndex, error, mode));
  const result = output.map((items) => [...items]);
  if (mode === "continueRegularOutput") {
    result[0] = [...(result[0] ?? []), ...errorItems];
  } else {
    const index = errorOutputIndex(registry, node);
    while (result.length <= index) result.push([]);
    result[index] = [...(result[index] ?? []), ...errorItems];
  }
  return result;
}

function errorItem(node: WorkflowNode, input: Item | undefined, itemIndex: number, error: NodeError, mode: string): Item {
  const itemError = { message: error.message, ...(error.description ? { description: error.description } : {}), node: node.name };
  if (mode === "continueRegularOutput") {
    return { json: { error: error.message }, error: itemError, pairedItem: { item: itemIndex } };
  }
  return { json: { ...(input?.json ?? {}), error: error.message }, error: itemError, pairedItem: { item: itemIndex } };
}

/** A whole-node failure under continue* (02 §7); null = stop the workflow. */
export function handleNodeError(registry: NodeTypeRegistry, node: WorkflowNode, error: NodeError, inputs: (Item[] | null)[]): (Item[] | null)[] | null {
  const mode = node.onError ?? "stopWorkflow";
  if (mode === "stopWorkflow" || error.code === "budget_exceeded" || error.code === "canceled") return null;
  const inputItems = inputs[0]?.length ? inputs[0] : [{ json: {} }];
  const affected = error.itemIndex !== undefined && inputItems[error.itemIndex] ? [error.itemIndex] : inputItems.map((_, index) => index);
  const errorItems = affected.map((index) => errorItem(node, inputItems[index], index, error, mode));
  if (mode === "continueRegularOutput") return [errorItems];
  const index = errorOutputIndex(registry, node);
  const output: (Item[] | null)[] = Array.from({ length: index + 1 }, () => []);
  output[index] = errorItems;
  return output;
}
