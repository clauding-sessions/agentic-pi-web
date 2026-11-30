// [agentic-fork] Built-in node catalog. Every built-in goes through the same registration as a
// plugin (11-plugins.md §4), so the plugin contract is exercised by the core itself.

import type { NodeType } from "../node-types";
import { NodeTypeRegistry } from "../registry";
import { ifNode, manualTrigger, noOp } from "./basic";
import { ACTION_NODES, PI_ACTION_NODES } from "./actions";
import { codeNode } from "./code";
import { DATA_NODES } from "./data";
import { FILE_CONVERSION_NODES } from "./files";
import { FLOW_NODES } from "./flow";
import { TRANSFORM_NODES } from "./transform";
import { mergeNode } from "./merge";
import { piAgent } from "./pi-agent";
import { AGENT_SUBNODES } from "./agent-subnodes";
import { piNotify } from "./notify";
import { fileTrigger, gitTrigger, sessionTrigger } from "./pi-triggers";
import { scheduleTrigger } from "./schedule-trigger";
import { setNode } from "./set";
import { stickyNote } from "./sticky-note";
import { respondToWebhook, webhookTrigger } from "./webhook";
import { errorTrigger, executeWorkflow, executeWorkflowTrigger, stopAndError } from "./workflow-calls";
import { approvalNode, chatTrigger, formNode, formTrigger } from "./hosted";
import { evaluationNode, evaluationTrigger } from "./evaluation";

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
  ...AGENT_SUBNODES,
  piNotify,
  ...PI_ACTION_NODES,
];

export function registerBuiltinNodes(registry: NodeTypeRegistry, extra: { pi?: readonly NodeType[] } = {}): NodeTypeRegistry {
  for (const definition of CORE_NODES) registry.register(definition, { namespace: "core", source: "builtin" });
  for (const definition of [...PI_NODES, ...(extra.pi ?? [])]) registry.register(definition, { namespace: "pi", source: "builtin" });
  return registry;
}

export function createBuiltinRegistry(extra: { pi?: readonly NodeType[] } = {}): NodeTypeRegistry {
  return registerBuiltinNodes(new NodeTypeRegistry(), extra);
}
