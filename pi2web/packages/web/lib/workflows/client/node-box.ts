// The canvas size of a node, which the canvas and the editor's placement share.
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import type { WorkflowNode } from "@/lib/workflows/types";

export const NODE_SIZE = { width: 100, height: 100 };

/** Wide enough for its eight sub-node ports with their short labels (06 §13). */
export const AGENT_SIZE = { width: 400, height: 100 };

export function nodeBox(node: Pick<WorkflowNode, "type" | "parameters">, description?: NodeTypeDescription): { width: number; height: number } {
  if (node.type === "core.stickyNote") return { width: Number(node.parameters.width) || 240, height: Number(node.parameters.height) || 160 };
  if (description?.group.includes("agent")) return AGENT_SIZE;
  if (description?.group.includes("subnode")) return { width: 70, height: 70 };
  return NODE_SIZE;
}
