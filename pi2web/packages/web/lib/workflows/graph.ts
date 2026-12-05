// [agentic-fork] Precomputed workflow graph: parents, children, inputs, sub-node bindings
// (02-engine.md §2). Pure, no registry access: port counts come from the caller.

import type { ConnectionType, WorkflowFile, WorkflowNode } from "./types";

export interface MainEdge {
  /** The other end's node name. */
  node: string;
  /** Output index on the source. */
  outputIndex: number;
  /** Input index on the target. */
  inputIndex: number;
}

export interface WorkflowGraph {
  nodes: Map<string, WorkflowNode>;
  /** source → outgoing main edges (node = target). */
  children: Map<string, MainEdge[]>;
  /** target → incoming main edges (node = source). */
  parents: Map<string, MainEdge[]>;
  /** root → type → sub-node names (connections run sub-node → root). */
  subNodes: Map<string, Map<ConnectionType, string[]>>;
  /** sub-node → its root nodes. */
  roots: Map<string, string[]>;
  /** Connections whose source or target node is missing. */
  dangling: { source: string; target: string; type: ConnectionType }[];
}

export function buildGraph(workflow: Pick<WorkflowFile, "nodes" | "connections">): WorkflowGraph {
  const nodes = new Map(workflow.nodes.map((node) => [node.name, node]));
  const children = new Map<string, MainEdge[]>();
  const parents = new Map<string, MainEdge[]>();
  const subNodes = new Map<string, Map<ConnectionType, string[]>>();
  const roots = new Map<string, string[]>();
  const dangling: WorkflowGraph["dangling"] = [];

  for (const [source, byType] of Object.entries(workflow.connections ?? {})) {
    for (const [rawType, outputs] of Object.entries(byType ?? {})) {
      const type = rawType as ConnectionType;
      (outputs ?? []).forEach((targets, outputIndex) => {
        for (const connection of targets ?? []) {
          if (!nodes.has(source) || !nodes.has(connection.node)) {
            dangling.push({ source, target: connection.node, type });
            continue;
          }
          if (type === "main") {
            const edge = { outputIndex, inputIndex: connection.index };
            const out = children.get(source) ?? [];
            out.push({ node: connection.node, ...edge });
            children.set(source, out);
            const incoming = parents.get(connection.node) ?? [];
            incoming.push({ node: source, ...edge });
            parents.set(connection.node, incoming);
          } else {
            const byRoot = subNodes.get(connection.node) ?? new Map<ConnectionType, string[]>();
            const list = byRoot.get(type) ?? [];
            if (!list.includes(source)) list.push(source);
            byRoot.set(type, list);
            subNodes.set(connection.node, byRoot);
            const rootList = roots.get(source) ?? [];
            if (!rootList.includes(connection.node)) rootList.push(connection.node);
            roots.set(source, rootList);
          }
        }
      });
    }
  }

  return { nodes, children, parents, subNodes, roots, dangling };
}

/** Canvas order of n8n v1: smaller y first, then smaller x. */
export function compareByPosition(left: WorkflowNode | undefined, right: WorkflowNode | undefined): number {
  const [lx, ly] = left?.position ?? [0, 0];
  const [rx, ry] = right?.position ?? [0, 0];
  return ly - ry || lx - rx;
}

/** The nodes at the other end of `name`'s main edges: its children or its parents. */
export function mainNeighbours(graph: WorkflowGraph, name: string, side: "children" | "parents"): WorkflowNode[] {
  return (graph[side].get(name) ?? []).flatMap((edge) => graph.nodes.get(edge.node) ?? []);
}

/** All nodes reachable through main edges from `start` (including it). */
export function reachableFrom(graph: WorkflowGraph, start: Iterable<string>): Set<string> {
  const seen = new Set<string>();
  const queue = [...start];
  // for…of also visits what the loop pushes.
  for (const name of queue) {
    if (seen.has(name)) continue;
    seen.add(name);
    for (const edge of graph.children.get(name) ?? []) queue.push(edge.node);
  }
  return seen;
}

/** All main ancestors of `node` (excluding it). */
export function ancestorsOf(graph: WorkflowGraph, node: string): Set<string> {
  const seen = new Set<string>();
  const queue = (graph.parents.get(node) ?? []).map((edge) => edge.node);
  // for…of also visits what the loop pushes.
  for (const name of queue) {
    if (seen.has(name)) continue;
    seen.add(name);
    for (const edge of graph.parents.get(name) ?? []) queue.push(edge.node);
  }
  return seen;
}

/** Rewrites connections and `$('Old')` / `$node["Old"]` references after a rename (03 tests). */
export function renameNodeReferences(text: string, oldName: string, newName: string): string {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const quoted = (quote: string) => new RegExp(`(\\$\\(\\s*${quote})${escape(oldName)}(${quote}\\s*\\))`, "g");
  const legacy = (quote: string) => new RegExp(`(\\$node\\[\\s*${quote})${escape(oldName)}(${quote}\\s*\\])`, "g");
  let result = text;
  for (const quote of ["'", "\"", "`"]) {
    result = result.replace(quoted(quote), `$1${newName}$2`).replace(legacy(quote), `$1${newName}$2`);
  }
  return result;
}
