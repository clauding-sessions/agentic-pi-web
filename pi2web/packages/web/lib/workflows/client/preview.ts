// A builder proposal or an old version on the canvas: its nodes, with the removed ones where they were.
import type { BuilderProposal } from "@/lib/api/workflows";
import { diffWorkflows } from "@/lib/workflows/builder/proposal";
import type { WorkflowFile } from "@/lib/workflows/types";

/** The canvas during a preview: the proposal plus the nodes and connections it removes, where they were. */
export interface WorkflowPreview {
  workflow: WorkflowFile;
  nodes: Map<string, "added" | "changed" | "removed">;
  edges: Set<string>;
  removedEdges: Set<string>;
}

/** A saved version the editor shows. */
export interface ShownVersion {
  versionId: string;
  workflow: WorkflowFile;
}

export function previewWorkflow(proposal: BuilderProposal, current: WorkflowFile): WorkflowPreview {
  const nodes = new Map<string, "added" | "changed" | "removed">();
  for (const name of proposal.diff.added) nodes.set(name, "added");
  for (const change of proposal.diff.changed) nodes.set(change.name, "changed");
  const taken = new Set(proposal.workflow.nodes.map((node) => node.name));
  const removed = current.nodes.filter((node) => proposal.diff.removed.includes(node.name) && !taken.has(node.name));
  for (const node of removed) nodes.set(node.name, "removed");
  // Removed connections stay drawn (struck through) between nodes the canvas still shows.
  const shown = new Set([...taken, ...removed.map((node) => node.name)]);
  const connections = structuredClone(proposal.workflow.connections ?? {});
  const removedEdges = new Set<string>();
  for (const edge of proposal.diff.removedEdges ?? []) {
    if (!shown.has(edge.source) || !shown.has(edge.target)) continue;
    const byType = (connections[edge.source] ??= {});
    const outputs = (byType[edge.type] ??= []);
    while (outputs.length <= edge.sourceIndex) outputs.push([]);
    const list = (outputs[edge.sourceIndex] ??= []);
    if (!list.some((target) => target.node === edge.target && target.index === edge.targetIndex)) list.push({ node: edge.target, type: edge.type, index: edge.targetIndex });
    removedEdges.add(`${edge.source}>${edge.target}`);
  }
  return {
    workflow: { ...proposal.workflow, nodes: [...proposal.workflow.nodes, ...removed], connections },
    nodes,
    edges: new Set(proposal.diff.addedEdges.map((edge) => `${edge.source}>${edge.target}`)),
    removedEdges,
  };
}

/** A shown version reuses the builder's preview: its differences to the base (another version or the current state). */
export function versionPreview(version: ShownVersion, base: WorkflowFile): WorkflowPreview {
  const pseudo: BuilderProposal = { id: version.versionId, summary: "", workflow: version.workflow, diff: diffWorkflows(base, version.workflow), issues: [], baseVersionId: base.versionId, createdAt: "" };
  return previewWorkflow(pseudo, base);
}
