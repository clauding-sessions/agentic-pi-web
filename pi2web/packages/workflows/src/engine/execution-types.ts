// What the execution manager is given: a start's input, its dependencies, and the state
// a waiting execution keeps.
import type { ResumeData, WaitRequest } from "../node-types.ts";
import type { WebhookResponse } from "../trigger-node-types.ts";
import type { ExecutionRepository } from "../db/executions.ts";
import type { AuditLog } from "../db/audit-log.ts";
import type { GlobalWorkflowSettings } from "../db/settings.ts";
import type { NodeTypeRegistry } from "../registry.ts";
import type {
  CustomData,
  ExecutionEvent,
  ExecutionMode,
  ExecutionSummary,
  Item,
  WorkflowFile,
  WorkflowNode,
} from "../types.ts";
import type { BinaryStore } from "./binary.ts";
import type { RunResult, StackEntry, WaitingEntry } from "./run-types.ts";

/** What a waiting execution keeps (`waiting_state`, 02 §1); the token only as its hash. */
export interface WaitingState {
  request: WaitRequest;
  tokenHash?: string;
  nodeContexts?: Record<string, Record<string, unknown>>;
}

/** One start: a trigger, a retry, a resume, a sub-workflow call or a manual run. */
export interface StartExecutionInput {
  workflow: WorkflowFile;
  mode: ExecutionMode;
  triggerNode?: string;
  triggerItems?: Item[];
  pinData?: Record<string, Item[]>;
  destinationNode?: string;
  retryOf?: string;
  parentExecutionId?: string;
  customData?: CustomData;
  /** Retry > everything else (02 §10). */
  priority?: number;
  /** Respond to Webhook answers through this (webhook responseMode `responseNode`). */
  sendWebhookResponse?: (response: WebhookResponse) => boolean;
  /** Nesting level of sub-workflow calls (0 = top level). */
  depth?: number;
  /** Values masked before anything of this execution is persisted (e.g. the webhook's credential). */
  secrets?: string[];
  /**
   * Continue from a state instead of the trigger: a resumed wait (`executionId` set, the same
   * execution), a retry or a partial run (a new execution).
   */
  /** A queued execution of an earlier process (status `new`): runs under its id (02 §8). */
  existingExecutionId?: string;
  resume?: { executionId?: string; runData: RunResult["runData"]; stack: StackEntry[]; waiting: WaitingEntry[]; resumeData?: ResumeData; nodeContexts?: Record<string, Record<string, unknown>> };
  /** Builder test run: agents and nodes with side effects only simulate (10 §2); inherited by sub-workflows. */
  dryRun?: boolean;
}

/** A decrypted credential, as a node may use it. */
export interface ResolvedCredential {
  id: string;
  name: string;
  type: string;
  data: Record<string, unknown>;
}

/** Persistence, settings and callbacks the manager works with; the engine knows no database. */
export interface ExecutionManagerDependencies {
  executions: ExecutionRepository;
  /** Credential uses are recorded here (P7). */
  auditLog: AuditLog;
  registry: () => NodeTypeRegistry;
  settings: () => GlobalWorkflowSettings;
  variables: () => Record<string, string>;
  environment: () => Record<string, string>;
  publish: (event: ExecutionEvent) => void;
  /** Persists staticData a run changed (trigger modes only). */
  saveStaticData?: (workflowId: string, staticData: Record<string, unknown>) => void;
  onFinished?: (summary: ExecutionSummary, result: RunResult, input: StartExecutionInput) => void;
  assertCwdAllowed?: (cwd: string) => Promise<void>;
  /** Decrypts a credential (`credential_decrypt_failed`, `missing_credential`). */
  resolveCredential?: (id: string) => ResolvedCredential;
  /** Saves values Pi2Web changed itself (a refreshed OAuth2 token). */
  saveCredentialData?: (id: string, data: Record<string, unknown>) => void;
  /** A saved workflow for Execute Workflow. */
  loadWorkflow?: (id: string) => WorkflowFile | undefined;
  /** Maps the caller's items onto the target trigger's input schema (Execute Workflow Trigger). */
  subWorkflowInput?: (trigger: WorkflowNode, items: Item[]) => Item[];
  /** workflow-data/ (01 §1); without it binaries stay inline. */
  binary?: BinaryStore;
}
