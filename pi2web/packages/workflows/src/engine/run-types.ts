import type { ExpressionStatics } from "../expressions/sandbox.ts";
import type { ResumeData, SubWorkflowRequest, SubWorkflowResult, WaitRequest } from "../node-types.ts";
import type { HttpRequestOptions, NodeLogger } from "../node-helper-types.ts";
import type { WebhookResponse } from "../trigger-node-types.ts";
import type { NodeTypeRegistry } from "../registry.ts";
import type {
  BinaryRef,
  CustomData,
  ExecutionEvent,
  ExecutionMode,
  ExecutionStatus,
  Item,
  NodeError,
  NodeRunSource,
  RunData,
  Usage,
  WorkflowFile,
  WorkflowNode,
} from "../types.ts";

// What a run is given and gives back (02-engine.md): its options and hooks,
// the limits, the stack of nodes to run, the waits, and the result.

export interface StackEntry {
  node: string;
  data: { main: (Item[] | null)[] };
  source: (NodeRunSource | null)[];
  /** Set when a waiting node runs again (02 §1 waiting → running). */
  resumeData?: ResumeData;
}

/** The form page of a wait (`/form-waiting/…`, P6): the same token as the resume webhook. */
export function formUrlOf(resumeUrl: string): string {
  return resumeUrl.replace("/webhook-waiting/", "/form-waiting/");
}

/** Thrown by `ctx.putExecutionToWait()`; the runner ends the run as `waiting`. */
export class WaitSignal extends Error {
  readonly request: WaitRequest;

  constructor(request: WaitRequest) {
    super("The execution waits");
    this.request = request;
    this.name = "WaitSignal";
  }
}

export interface WaitingEntry {
  node: string;
  data: { main: (Item[] | null)[] };
  source: (NodeRunSource | null)[];
}

export interface RunnerLimits {
  maxNodeExecutions: number;
  maxRunsPerNode: number;
  maxItemsPerOutput: number;
  /** Seconds; -1 or undefined = none. */
  executionTimeout?: number;
  budget?: { maxCostUsd?: number; maxTokens?: number };
  /** How long a node may ignore an abort before the engine gives up on it. */
  abortGraceMs: number;
}

export const DEFAULT_LIMITS: RunnerLimits = {
  maxNodeExecutions: 10_000,
  maxRunsPerNode: 1_000,
  maxItemsPerOutput: 10_000,
  abortGraceMs: 10_000,
};

export interface RunnerHooks {
  onEvent?(event: ExecutionEvent): void;
  /** After every node run (persistence of progress, 02 §11). */
  onNodeFinished?(snapshot: { runData: RunData; stack: StackEntry[]; waiting: WaitingEntry[]; node: string }): void;
  getCredentials?(node: WorkflowNode, name: string): Promise<Record<string, unknown>>;
  /** `ctx.helpers.httpRequest` with the node's credential applied (P7); default: no credentials. */
  httpRequest?(node: WorkflowNode, options: HttpRequestOptions, signal: AbortSignal): Promise<unknown>;
  /** Default: the folder must exist. The manager checks Pi2Web's file allow-list. */
  assertCwdAllowed?(cwd: string): Promise<void>;
  /** Respond to Webhook (responseMode `responseNode`); false = nobody waits for it. */
  sendWebhookResponse?(response: WebhookResponse): boolean;
  /** Execute Workflow: the manager starts the target as `integrated` child. */
  executeWorkflow?(request: SubWorkflowRequest, caller: { node: WorkflowNode; signal: AbortSignal }): Promise<SubWorkflowResult>;
  /** Binary data of this execution (workflow-data/); without it binaries stay inline. */
  binary?: { write(data: Buffer, meta: { fileName?: string; mimeType?: string }): BinaryRef; read(ref: BinaryRef): Buffer };
  logger?: NodeLogger;
}

export interface RunOptions {
  executionId: string;
  workflow: WorkflowFile;
  mode: ExecutionMode;
  registry: NodeTypeRegistry;
  /** Trigger to start from; default: the first enabled trigger by canvas position. */
  startNode?: string;
  /** Items the trigger emitted; default: its manualTrigger() (manual) or one empty item. */
  triggerItems?: Item[];
  /** Pin data is honoured only in manual and builder test runs (02 §4). */
  pinData?: Record<string, Item[]>;
  statics?: Partial<Pick<ExpressionStatics, "vars" | "env" | "timezone">> & { resumeUrl?: string };
  customData?: CustomData;
  signal?: AbortSignal;
  limits?: Partial<RunnerLimits>;
  hooks?: RunnerHooks;
  /** Continue a persisted run (recovery, resume, retry): `resumeData` goes to the first stack entry. */
  resume?: { runData: RunData; stack: StackEntry[]; waiting: WaitingEntry[]; resumeData?: ResumeData; nodeContexts?: Record<string, Record<string, unknown>> };
  /** Stop after this node ran (Execute step, 02 §12). */
  destinationNode?: string;
  /** Builder test run: nodes with side effects are simulated (10 §2). */
  dryRun?: boolean;
}

export interface RunResult {
  status: Extract<ExecutionStatus, "success" | "error" | "canceled" | "waiting">;
  /** Set with status `waiting`. */
  wait?: WaitRequest;
  /** Per-node execution state (Loop Over Items), kept across waits. */
  nodeContexts?: Record<string, Record<string, unknown>>;
  runData: RunData;
  lastNodeExecuted?: string;
  error?: NodeError & { node?: string };
  costUsd: number;
  tokens: Usage;
  customData: CustomData;
  stack: StackEntry[];
  waiting: WaitingEntry[];
  /** Output items of the last executed node (Execute Workflow semantics). */
  lastNodeOutput?: Item[];
  /** Set by the manager on a webhook or form wait: the plain token of its one-time URL, never persisted. */
  resumeToken?: string;
}
