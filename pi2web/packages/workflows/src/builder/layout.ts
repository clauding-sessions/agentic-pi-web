// Tidy up (09-ui.md §3.2) for proposals: a layered left-to-right layout. Each main node sits in
// the column of its longest path from a start node, rows follow the parents' order (barycentre),
// back edges of loops are ignored, and sub-nodes line up under their root. The editor has the same
// layout (packages/web/lib/workflows/client/layout.ts); the server places a proposal's new nodes.

import { buildGraph, compareByPosition } from "../graph.ts";
import type { WorkflowFile } from "../types.ts";

const GRID = 20;

function snap(value: number): number {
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

export interface NodeBox {
  width: number;
  height: number;
}

const COLUMN_GAP = 120;
const ROW_GAP = 80;
const SUBNODE_GAP = 60;
const SUBNODE_SPACING = 120;

export function tidyUpPositions(
  workflow: Pick<WorkflowFile, "nodes" | "connections">,
  boxOf: (name: string) => NodeBox,
  origin: [number, number] = [0, 0],
): Record<string, [number, number]> {
  const graph = buildGraph(workflow);
  const subNodes = new Set(graph.roots.keys());
  const mainNodes = workflow.nodes.filter((node) => !subNodes.has(node.name));

  // Back edges: found by a DFS from the start nodes in canvas order.
  const back = new Set<string>();
  const state = new Map<string, 1 | 2>();
  const visit = (name: string) => {
    state.set(name, 1);
    for (const edge of graph.children.get(name) ?? []) {
      const seen = state.get(edge.node);
      if (seen === 1) back.add(`${name}\u0000${edge.node}`);
      else if (!seen) visit(edge.node);
    }
    state.set(name, 2);
  };
  const starts = mainNodes.filter((node) => !(graph.parents.get(node.name) ?? []).length).sort(compareByPosition);
  for (const node of starts) if (!state.has(node.name)) visit(node.name);
  for (const node of [...mainNodes].sort(compareByPosition)) if (!state.has(node.name)) visit(node.name);

  // Longest-path layering over forward edges (Kahn).
  const layer = new Map<string, number>();
  const indegree = new Map<string, number>();
  for (const node of mainNodes) indegree.set(node.name, 0);
  for (const node of mainNodes) {
    for (const edge of graph.children.get(node.name) ?? []) {
      if (back.has(`${node.name}\u0000${edge.node}`) || !indegree.has(edge.node)) continue;
      indegree.set(edge.node, (indegree.get(edge.node) ?? 0) + 1);
    }
  }
  const queue = mainNodes.filter((node) => indegree.get(node.name) === 0).sort(compareByPosition).map((node) => node.name);
  for (const name of queue) layer.set(name, 0);
  while (queue.length) {
    const name = queue.shift() ?? "";
    for (const edge of graph.children.get(name) ?? []) {
      if (back.has(`${name}\u0000${edge.node}`) || !indegree.has(edge.node)) continue;
      layer.set(edge.node, Math.max(layer.get(edge.node) ?? 0, (layer.get(name) ?? 0) + 1));
      indegree.set(edge.node, (indegree.get(edge.node) ?? 0) - 1);
      if (indegree.get(edge.node) === 0) queue.push(edge.node);
    }
  }

  const columns: string[][] = [];
  for (const node of mainNodes) {
    const index = layer.get(node.name) ?? 0;
    (columns[index] ??= []).push(node.name);
  }

  // Row order: the first column by canvas position, later ones by their parents' rows and output index.
  const rank = new Map<string, number>();
  const byName = new Map(workflow.nodes.map((node) => [node.name, node]));
  columns.forEach((column, index) => {
    if (index === 0) column.sort((left, right) => compareByPosition(byName.get(left), byName.get(right)));
    else {
      const score = (name: string) => {
        const parents = (graph.parents.get(name) ?? []).filter((edge) => rank.has(edge.node));
        if (!parents.length) return Number.MAX_SAFE_INTEGER;
        return parents.reduce((sum, edge) => sum + (rank.get(edge.node) ?? 0) * 100 + edge.outputIndex, 0) / parents.length;
      };
      column.sort((left, right) => score(left) - score(right) || compareByPosition(byName.get(left), byName.get(right)));
    }
    column.forEach((name, row) => rank.set(name, row));
  });

  // Row heights include the sub-node band below a root.
  const subOf = (name: string) => [...(graph.subNodes.get(name)?.values() ?? [])].flat();
  const rowHeight = (name: string) => {
    const box = boxOf(name);
    const subs = subOf(name);
    if (!subs.length) return box.height;
    return box.height + SUBNODE_GAP + Math.max(...subs.map((sub) => boxOf(sub).height)) + 40;
  };

  const positions: Record<string, [number, number]> = {};
  let x = origin[0];
  for (const column of columns) {
    if (!column) continue;
    const width = Math.max(...column.map((name) => boxOf(name).width));
    const heights = column.map(rowHeight);
    const total = heights.reduce((sum, height) => sum + height, 0) + ROW_GAP * (column.length - 1);
    let y = origin[1] - total / 2;
    column.forEach((name, row) => {
      const box = boxOf(name);
      const nodeX = x + (width - box.width) / 2;
      positions[name] = [snap(nodeX), snap(y)];
      const subs = subOf(name).filter((sub) => !positions[sub]);
      const spread = (subs.length - 1) * SUBNODE_SPACING;
      subs.forEach((sub, index) => {
        const subBox = boxOf(sub);
        positions[sub] = [
          snap(nodeX + box.width / 2 - spread / 2 + index * SUBNODE_SPACING - subBox.width / 2),
          snap(y + box.height + SUBNODE_GAP),
        ];
      });
      y += (heights[row] ?? 0) + ROW_GAP;
    });
    x += width + COLUMN_GAP;
  }
  // Sub-nodes without a laid-out root (should not happen) keep their place.
  for (const node of workflow.nodes) if (!positions[node.name]) positions[node.name] = [snap(node.position[0]), snap(node.position[1])];
  return positions;
}
