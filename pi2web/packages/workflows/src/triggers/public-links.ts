// Which nodes the public listener serves (T9.4/7, W2): webhook, form and chat
// triggers and plugin triggers with a webhook, a Wait node resumed by a
// webhook, a Form page; an approval's page too, though its answer is no data.
// Without a public address their links stay empty, and the editor says so.
import { APPROVAL_NODE_TYPE } from "../nodes/hosted.ts";
import type { NodeTypeRegistry } from "../registry.ts";
import type { WorkflowFile, WorkflowNode } from "../types.ts";

/** Whether the public listener's requests (a call, a submission, a resume) become this node's output. */
export function fedByPublicListener(node: WorkflowNode, registry: NodeTypeRegistry): boolean {
  if (node.disabled) return false;
  if (registry.get(node.type)?.definition.webhook) return true;
  if (node.type === "core.wait") return node.parameters.resume === "webhook";
  // A Form page waits for a submission; its completion operation only answers.
  if (node.type === "core.form") return (node.parameters.operation ?? "page") !== "completion";
  return false;
}

/** The names of the workflow's nodes that need a public link. */
export function publicLinkNodes(workflow: Pick<WorkflowFile, "nodes">, registry: NodeTypeRegistry): string[] {
  return workflow.nodes.filter((node) => fedByPublicListener(node, registry) || (node.type === APPROVAL_NODE_TYPE && !node.disabled)).map((node) => node.name);
}
