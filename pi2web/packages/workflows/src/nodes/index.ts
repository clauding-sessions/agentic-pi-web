// Built-in node catalog. Every built-in goes through the same registration as a
// plugin (11-plugins.md §4), so the plugin contract is exercised by the core itself.

import type { NodeType } from "../node-types.ts";
import { NodeTypeRegistry } from "../registry.ts";
import { ifNode, manualTrigger, noOp } from "./basic.ts";
import { ACTION_NODES } from "./actions.ts";
import { gitNode } from "./git.ts";
import { piSessionNode } from "./pi-session.ts";
import { codeNode } from "./code.ts";
import { DATA_NODES } from "./data.ts";
import { FILE_CONVERSION_NODES } from "./files.ts";
import { FLOW_NODES } from "./flow.ts";
import { TRANSFORM_NODES } from "./transform.ts";
import { mergeNode } from "./merge.ts";
import { piAgent } from "./pi-agent.ts";
import { remoteAgent } from "./remote-agent.ts";
import { AGENT_SUBNODES } from "./agent-subnodes.ts";
import { piNotify } from "./notify.ts";
import { sessionTrigger } from "./session-trigger.ts";
import { gitTrigger } from "./git-trigger.ts";
import { fileTrigger } from "./file-trigger.ts";
import { scheduleTrigger } from "./schedule-trigger.ts";
import { setNode } from "./set.ts";
import { stickyNote } from "./sticky-note.ts";
import { webhookTrigger } from "./webhook.ts";
import { respondToWebhook } from "./respond-to-webhook.ts";
import { errorTrigger, executeWorkflow, executeWorkflowTrigger, stopAndError } from "./workflow-calls.ts";
import { approvalNode } from "./approval.ts";
import { chatTrigger } from "./chat-trigger.ts";
import { formNode, formTrigger } from "./form-nodes.ts";
import { evaluationNode, evaluationTrigger } from "./evaluation.ts";

export const CORE_NODES: readonly NodeType[] = [noOp, ifNode, mergeNode, setNode, stickyNote, executeWorkflow, stopAndError, respondToWebhook, ...FLOW_NODES, ...DATA_NODES, ...TRANSFORM_NODES, ...FILE_CONVERSION_NODES, codeNode, ...ACTION_NODES, formNode, approvalNode, evaluationNode];
export const PI_NODES: readonly NodeType[] = [
  manualTrigger,
  scheduleTrigger,
  webhookTrigger,
  formTrigger,
  chatTrigger,
  evaluationTrigger,
  executeWorkflowTrigger,
  errorTrigger,
  sessionTrigger,
  fileTrigger,
  gitTrigger,
  piAgent,
  remoteAgent,
  ...AGENT_SUBNODES,
  piNotify,
  gitNode,
  piSessionNode,
];

export function registerBuiltinNodes(registry: NodeTypeRegistry, extra: { pi?: readonly NodeType[] } = {}): NodeTypeRegistry {
  for (const definition of CORE_NODES) registry.register(definition, { namespace: "core", source: "builtin" });
  for (const definition of [...PI_NODES, ...(extra.pi ?? [])]) registry.register(definition, { namespace: "pi", source: "builtin" });
  return registry;
}

export function createBuiltinRegistry(extra: { pi?: readonly NodeType[] } = {}): NodeTypeRegistry {
  return registerBuiltinNodes(new NodeTypeRegistry(), extra);
}
