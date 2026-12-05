// [agentic-fork] Where the editor puts a new node and which node the arrow keys select next
// (09-ui.md §3.3): next to the output it grows from, between the two ends of a connection, below
// an agent with its sub-nodes, or in the middle of the view.
import { buildGraph, compareByPosition, mainNeighbours } from "@/lib/workflows/graph";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import type { ConnectionType, Params, WorkflowFile, WorkflowNode } from "@/lib/workflows/types";
import type { ConnectInput } from "./editor-ops";

/** What the Node Creator was opened for. */
export interface CreatorRequest {
  mode: "trigger" | "action" | "all";
  /** "+" on an output: the new node follows it. */
  from?: { node: string; output: number };
  /** "+" on a connection: the new node goes in between. */
  edge?: ConnectInput;
  /** A point on the canvas (the pane's context menu). */
  at?: [number, number];
  /** "+" on an agent's sub-node port. */
  subnode?: { agent: string; port: ConnectionType };
}

/** A Node Creator entry with its name and parameters filled in, such as an agent profile. */
export interface CreatorPreset {
  name: string;
  parameters: Params;
}

export type Direction = "left" | "right" | "up" | "down";

/** The gap a node inserted on a connection opens to its right. */
export const INSERT_SHIFT = 160;

/**
 * The position of a node the Node Creator adds. `outputsOf` counts a node's main outputs and
 * `boxOf` gives its canvas size; `fallback` is the middle of the view.
 */
export function newNodePosition(
  workflow: WorkflowFile,
  request: CreatorRequest,
  fallback: [number, number],
  boxOf: (node: WorkflowNode) => { width: number; height: number },
  outputsOf: (node: WorkflowNode) => number,
): [number, number] {
  const { subnode, from, edge } = request;
  let position = request.at ?? fallback;
  if (subnode) {
    // Below the agent, next to the sub-nodes it already has.
    const agent = workflow.nodes.find((node) => node.name === subnode.agent);
    if (agent) {
      const existing = Object.entries(workflow.connections ?? {}).filter(([, byType]) => Object.entries(byType ?? {}).some(([portType, outputs]) => portType !== "main" && (outputs ?? []).flat().some((target) => target?.node === agent.name))).length;
      position = [agent.position[0] + existing * 100, agent.position[1] + 200];
    }
  }
  if (from) {
    const source = workflow.nodes.find((node) => node.name === from.node);
    if (source) {
      const box = boxOf(source);
      const outputs = outputsOf(source);
      position = [source.position[0] + box.width + 120, source.position[1] + (from.output - (outputs - 1) / 2) * 140];
    }
  } else if (edge) {
    const source = workflow.nodes.find((node) => node.name === edge.source);
    const target = workflow.nodes.find((node) => node.name === edge.target);
    if (source && target) position = [(source.position[0] + target.position[0]) / 2, (source.position[1] + target.position[1]) / 2 + 60];
  }
  return position;
}

/** A project workflow's folder fills the new node's folder fields (agent cwd, repository, …). */
export function projectFolderParameters(type: NodeTypeDescription, projectCwd: string | undefined): Record<string, string> {
  if (!projectCwd) return {};
  return Object.fromEntries(type.properties
    .filter((property) => property.typeOptions?.loadOptionsMethod === "projects" && property.type === "string" && !property.default)
    .map((property) => [property.name, projectCwd]));
}

/** Room for a node inserted at `x`: every other node from there on moves one column right. */
export function shiftRightOf(workflow: WorkflowFile, inserted: string, x: number): Record<string, [number, number]> {
  const shift: Record<string, [number, number]> = {};
  for (const node of workflow.nodes) if (node.name !== inserted && node.position[0] >= x) shift[node.name] = [node.position[0] + INSERT_SHIFT, node.position[1]];
  return shift;
}

/** The first node to select when nothing is: the top-left one, sticky notes aside. */
export function firstNode(workflow: WorkflowFile): WorkflowNode | undefined {
  return workflow.nodes.filter((node) => node.type !== "core.stickyNote").sort(compareByPosition)[0];
}

/**
 * The node an arrow key moves the selection to: right and left follow main connections, up and
 * down step through the siblings (the children of the first parent, or the nodes in the column).
 */
export function neighbourIn(workflow: WorkflowFile, from: string, direction: Direction): string | undefined {
  const graph = buildGraph(workflow);
  if (direction === "right") return mainNeighbours(graph, from, "children").sort(compareByPosition)[0]?.name;
  if (direction === "left") return mainNeighbours(graph, from, "parents").sort(compareByPosition)[0]?.name;
  const self = graph.nodes.get(from);
  if (!self) return undefined;
  const parent = (graph.parents.get(from) ?? [])[0]?.node;
  const siblings = parent
    ? mainNeighbours(graph, parent, "children")
    : workflow.nodes.filter((node) => node.type !== "core.stickyNote" && node.position[0] === self.position[0]);
  const sorted = [...new Set(siblings)].sort((left, right) => left.position[1] - right.position[1]);
  const index = sorted.findIndex((node) => node.name === from);
  return sorted[direction === "up" ? index - 1 : index + 1]?.name;
}
