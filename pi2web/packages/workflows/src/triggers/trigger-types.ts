// The trigger manager's types: its status, a workflow's activation state, webhook routes,
// what the manager depends on, and what it keeps per active workflow.
import type { DatabaseSync } from "node:sqlite";
import type { StartExecutionInput } from "../engine/execution-types.ts";
import type { RunResult } from "../engine/run-types.ts";
import type { TriggerHandle } from "../trigger-node-types.ts";
import type { NodeTypeRegistry } from "../registry.ts";
import type { ExecutionSummary, Issue, WorkflowFile, WorkflowNode } from "../types.ts";

export type TriggerManagerStatus = "starting" | "ready" | "passive" | "draining" | "stopped";

export interface ActivationState {
  active: boolean;
  error?: string;
  issues?: Issue[];
  webhookUrls?: string[];
  nextRunAt?: string;
}

export interface WebhookRoute {
  method: string;
  path: string;
  segments: string[];
  isDynamic: boolean;
  workflow: WorkflowFile;
  node: WorkflowNode;
  kind: "production" | "test";
  expiresAt?: number;
}

export interface TriggerManagerDependencies {
  db: DatabaseSync;
  lockPath: string;
  workflowsDir: string;
  /** Every folder with workflow files (global and project folders); default: workflowsDir. */
  watchDirs?: () => string[];
  registry: () => NodeTypeRegistry;
  load: (id: string) => WorkflowFile | undefined;
  listActive: () => string[];
  setActive: (id: string, active: boolean) => WorkflowFile;
  /** Index sync after a file changed outside Pi2Web. */
  syncIndex: () => { changed: string[]; removed: string[] };
  validateForActivation: (workflow: WorkflowFile) => Issue[];
  start: (input: StartExecutionInput) => { executionId: string; done: Promise<ExecutionSummary>; result: Promise<RunResult | undefined> };
  isWorkflowBusy: (workflowId: string) => boolean;
  assertPathAllowed: (path: string) => Promise<void>;
  audit: (action: string, details: { workflowId?: string; executionId?: string; data?: unknown }) => void;
  timezone: () => string;
  /** Whether an agent node may write or run commands (profile, sub-nodes); default: its tool preset. */
  agentMayWrite?: (workflow: WorkflowFile, node: WorkflowNode) => boolean;
  /** Called once this process holds the lock (at start or after a takeover): recovery, pruning. */
  onReady?: () => void;
  /** Credentials for plugin triggers (`getCredentials`, `helpers.httpRequest`; P7). */
  resolveCredential?: (id: string) => { id: string; name: string; type: string; data: Record<string, unknown> };
  saveCredentialData?: (id: string, data: Record<string, unknown>) => void;
  /** Fire-and-forget hooks for the UI (activation changed). */
  onActivationChanged?: (workflowId: string) => void;
  now?: () => number;
}

export interface ActiveTrigger {
  node: WorkflowNode;
  handle: TriggerHandle;
}

export interface ActiveWorkflow {
  workflow: WorkflowFile;
  triggers: ActiveTrigger[];
  routes: WebhookRoute[];
}
