// @pi2web/workflow-sdk (11-plugins.md §7): the plugin contract, typing helpers and a test
// harness that runs a node or a trigger with a fake context, so a plugin is testable without Pi Web.

export * from "./types.ts";
export * from "./node-types.ts";
export * from "./trigger-node-types.ts";
export * from "./node-helper-types.ts";
export { runNode, runTrigger, type RunNodeOptions, type RunNodeResult, type RunTriggerResult } from "./harness.ts";

import type { CredentialTypeModule, NodeType } from "./node-types.ts";

/** The current plugin interface version (11 §5). */
export const API_VERSION = 1 as const;

/** A credential type of a plugin (11 §3); `CredentialTypeModule` in the contract. */
export type CredentialType = CredentialTypeModule;

/** The `pi.workflow` part of a plugin's package.json (11 §1). */
export interface WorkflowPluginManifest {
  apiVersion: 1;
  namespace: string;
  nodes: string[];
  credentials?: string[];
  icons?: string;
}

/** Typing helper: `export default defineNode({ … })`. */
export function defineNode<T extends NodeType>(node: T): T {
  return node;
}

/** Typing helper: `export default defineCredential({ … })`. */
export function defineCredential<T extends CredentialType>(credential: T): T {
  return credential;
}
