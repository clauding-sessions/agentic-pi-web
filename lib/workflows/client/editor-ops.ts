// [agentic-fork] Pure editor operations on a workflow (09-ui.md §3.3). Every function returns a new
// workflow and leaves its input untouched, so the store can keep snapshots for undo.
// Client-safe: no Node imports.

import { renameNodeReferences } from "../graph";
import { newId } from "../ids";
import type { Connection, ConnectionType, Connections, Item, ParameterValue, Params, WorkflowFile, WorkflowNode } from "../types";

export const GRID = 20;

export function snap(value: number): number {
  return Math.round(value / GRID) * GRID;
}

/** A name not yet used in the workflow: `Name`, `Name1`, `Name2` … (n8n's rule). */
export function uniqueNodeName(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  const stem = base.replace(/\d+$/, "");
  for (let index = 1; ; index += 1) {
    const candidate = `${stem}${index}`;
    if (!used.has(candidate)) return candidate;
  }
}

function cloneConnections(connections: Connections): Connections {
  return structuredClone(connections ?? {});
}

/** Drops empty output slots and empty sources so saved JSON stays tidy. */
function pruneConnections(connections: Connections): Connections {
  const result: Connections = {};
  for (const [source, byType] of Object.entries(connections)) {
    const kept: Connections[string] = {};
    for (const [type, outputs] of Object.entries(byType ?? {})) {
      const list = (outputs ?? []).map((targets) => targets ?? []);
      while (list.length && list[list.length - 1].length === 0) list.pop();
      if (list.length) kept[type as ConnectionType] = list;
    }
    if (Object.keys(kept).length) result[source] = kept;
  }
  return result;
}

export interface NewNodeInput {
  type: string;
  typeVersion: number;
  name: string;
  position: [number, number];
  parameters?: Params;
  /** Webhook-like types get their stable webhook id (the default path) at once. */
  webhook?: boolean;
}

export function addNode(workflow: WorkflowFile, input: NewNodeInput): { workflow: WorkflowFile; node: WorkflowNode } {
  const node: WorkflowNode = {
    id: newId(),
    name: uniqueNodeName(input.name, workflow.nodes.map((entry) => entry.name)),
    type: input.type,
    typeVersion: input.typeVersion,
    position: [snap(input.position[0]), snap(input.position[1])],
    parameters: structuredClone(input.parameters ?? {}),
    ...(input.webhook ? { webhookId: globalThis.crypto.randomUUID() } : {}),
  };
  return { workflow: { ...workflow, nodes: [...workflow.nodes, node] }, node };
}

export function removeNodes(workflow: WorkflowFile, names: readonly string[]): WorkflowFile {
  const removed = new Set(names);
  if (!removed.size) return workflow;
  const connections: Connections = {};
  for (const [source, byType] of Object.entries(workflow.connections ?? {})) {
    if (removed.has(source)) continue;
    const kept: Connections[string] = {};
    for (const [type, outputs] of Object.entries(byType ?? {})) {
      kept[type as ConnectionType] = (outputs ?? []).map((targets) => (targets ?? []).filter((target) => !removed.has(target.node)));
    }
    connections[source] = kept;
  }
  const pinData = Object.fromEntries(Object.entries(workflow.pinData ?? {}).filter(([name]) => !removed.has(name)));
  return {
    ...workflow,
    nodes: workflow.nodes.filter((node) => !removed.has(node.name)),
    connections: pruneConnections(connections),
    pinData,
  };
}

export function moveNodes(workflow: WorkflowFile, positions: Record<string, [number, number]>): WorkflowFile {
  let changed = false;
  const nodes = workflow.nodes.map((node) => {
    const next = positions[node.name];
    if (!next) return node;
    const position: [number, number] = [snap(next[0]), snap(next[1])];
    if (position[0] === node.position[0] && position[1] === node.position[1]) return node;
    changed = true;
    return { ...node, position };
  });
  return changed ? { ...workflow, nodes } : workflow;
}

export type NodePatch = Partial<Omit<WorkflowNode, "id" | "name" | "type">>;

export function updateNode(workflow: WorkflowFile, name: string, patch: NodePatch): WorkflowFile {
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) => {
      if (node.name !== name) return node;
      const next: WorkflowNode = { ...node, ...structuredClone(patch) };
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete (next as unknown as Record<string, unknown>)[key];
      }
      return next;
    }),
  };
}

/** Sets one parameter by top-level name (undefined removes it, so its default applies again). */
export function setParameter(workflow: WorkflowFile, nodeName: string, parameter: string, value: ParameterValue | undefined): WorkflowFile {
  const node = workflow.nodes.find((entry) => entry.name === nodeName);
  if (!node) return workflow;
  const parameters: Params = { ...node.parameters };
  if (value === undefined) delete parameters[parameter];
  else parameters[parameter] = structuredClone(value);
  return updateNode(workflow, nodeName, { parameters });
}

export interface ConnectInput {
  source: string;
  sourceOutput: number;
  target: string;
  targetInput: number;
  type?: ConnectionType;
}

export function hasConnection(workflow: WorkflowFile, input: ConnectInput): boolean {
  const type = input.type ?? "main";
  return (workflow.connections?.[input.source]?.[type]?.[input.sourceOutput] ?? [])
    .some((target) => target.node === input.target && target.index === input.targetInput && target.type === type);
}

export function connect(workflow: WorkflowFile, input: ConnectInput): WorkflowFile {
  const type = input.type ?? "main";
  if (input.source === input.target && type === "main") return workflow;
  if (hasConnection(workflow, input)) return workflow;
  const names = new Set(workflow.nodes.map((node) => node.name));
  if (!names.has(input.source) || !names.has(input.target)) return workflow;
  const connections = cloneConnections(workflow.connections);
  const byType = connections[input.source] ?? {};
  const outputs = byType[type] ?? [];
  while (outputs.length <= input.sourceOutput) outputs.push([]);
  const targets = outputs[input.sourceOutput] ?? [];
  const connection: Connection = { node: input.target, type, index: input.targetInput };
  outputs[input.sourceOutput] = [...targets, connection];
  byType[type] = outputs;
  connections[input.source] = byType;
  return { ...workflow, connections };
}

export function disconnect(workflow: WorkflowFile, input: ConnectInput): WorkflowFile {
  const type = input.type ?? "main";
  if (!hasConnection(workflow, input)) return workflow;
  const connections = cloneConnections(workflow.connections);
  const outputs = connections[input.source]![type]!;
  outputs[input.sourceOutput] = (outputs[input.sourceOutput] ?? [])
    .filter((target) => !(target.node === input.target && target.index === input.targetInput && target.type === type));
  return { ...workflow, connections: pruneConnections(connections) };
}

function rewriteStrings(value: ParameterValue, rewrite: (text: string) => string): ParameterValue {
  if (typeof value === "string") return value.startsWith("=") ? rewrite(value) : value;
  if (Array.isArray(value)) return value.map((entry) => rewriteStrings(entry, rewrite));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, rewriteStrings(entry, rewrite)]));
  }
  return value;
}

/**
 * Renames a node and everything that points at it: connections, pin data and expressions
 * referencing it by `$('Name')` or `$node["Name"]` (09 §3.3), as one change.
 */
export function renameNode(workflow: WorkflowFile, oldName: string, requested: string): { workflow: WorkflowFile; name: string } {
  const trimmed = requested.trim();
  if (!trimmed || trimmed === oldName || !workflow.nodes.some((node) => node.name === oldName)) return { workflow, name: oldName };
  const newName = uniqueNodeName(trimmed, workflow.nodes.filter((node) => node.name !== oldName).map((node) => node.name));
  const rewrite = (text: string) => renameNodeReferences(text, oldName, newName);
  const nodes = workflow.nodes.map((node) => ({
    ...node,
    ...(node.name === oldName ? { name: newName } : {}),
    parameters: rewriteStrings(node.parameters, rewrite) as Params,
  }));
  const connections: Connections = {};
  for (const [source, byType] of Object.entries(workflow.connections ?? {})) {
    const renamed: Connections[string] = {};
    for (const [type, outputs] of Object.entries(byType ?? {})) {
      renamed[type as ConnectionType] = (outputs ?? []).map((targets) => (targets ?? []).map((target) => (
        target.node === oldName ? { ...target, node: newName } : target
      )));
    }
    connections[source === oldName ? newName : source] = renamed;
  }
  const pinData: Record<string, Item[]> = {};
  for (const [name, items] of Object.entries(workflow.pinData ?? {})) pinData[name === oldName ? newName : name] = items;
  return { workflow: { ...workflow, nodes, connections, pinData }, name: newName };
}

export function setPinData(workflow: WorkflowFile, nodeName: string, items: Item[] | undefined): WorkflowFile {
  const pinData = { ...(workflow.pinData ?? {}) };
  if (items === undefined) delete pinData[nodeName];
  else pinData[nodeName] = structuredClone(items);
  return { ...workflow, pinData };
}

/** Inserts a node into an existing main connection: source → node → target. */
export function insertOnConnection(workflow: WorkflowFile, edge: ConnectInput, nodeName: string): WorkflowFile {
  let next = disconnect(workflow, edge);
  next = connect(next, { source: edge.source, sourceOutput: edge.sourceOutput, target: nodeName, targetInput: 0 });
  return connect(next, { source: nodeName, sourceOutput: 0, target: edge.target, targetInput: edge.targetInput });
}
