// [agentic-fork] Workflow data model (docs/specs/workflows/01-data-model.md).
// Shared by server and client: no Node imports here.

export const WORKFLOW_SCHEMA_VERSION = 1;

export type ConnectionType =
  | "main"
  | "ai_model"
  | "ai_subagent"
  | "ai_skills"
  | "ai_mcp"
  | "ai_tools"
  | "ai_tool"
  | "ai_memory"
  | "ai_outputParser";

export const CONNECTION_TYPES: readonly ConnectionType[] = [
  "main",
  "ai_model",
  "ai_subagent",
  "ai_skills",
  "ai_mcp",
  "ai_tools",
  "ai_tool",
  "ai_memory",
  "ai_outputParser",
];

export interface ResourceLocatorValue {
  __rl: true;
  mode: "list" | "id" | "url";
  value: string;
}

export type ParameterValue =
  | string
  | number
  | boolean
  | null
  | ParameterValue[]
  | { [key: string]: ParameterValue };

export type Params = Record<string, ParameterValue>;

export interface Connection {
  node: string;
  type: ConnectionType;
  index: number;
}

/** Outer array: the source's output index; inner array: its targets. */
export type Connections = Record<string, Partial<Record<ConnectionType, (Connection[] | null)[]>>>;

export type OnErrorMode = "stopWorkflow" | "continueRegularOutput" | "continueErrorOutput";

export interface WorkflowNode {
  id: string;
  name: string;
  type: string;
  typeVersion: number;
  position: [number, number];
  parameters: Params;
  credentials?: Record<string, { id: string; name: string }>;
  disabled?: boolean;
  notes?: string;
  notesInFlow?: boolean;
  retryOnFail?: boolean;
  maxTries?: number;
  waitBetweenTries?: number;
  onError?: OnErrorMode;
  executeOnce?: boolean;
  alwaysOutputData?: boolean;
  webhookId?: string;
}

export interface WorkflowSettings {
  timezone?: string;
  errorWorkflow?: string;
  executionTimeout?: number;
  saveDataSuccessExecution?: "all" | "none";
  saveDataErrorExecution?: "all" | "none";
  saveManualExecutions?: boolean;
  saveExecutionProgress?: boolean;
  autoResumeCrashed?: boolean;
  concurrency?: number;
  callerPolicy?: "any" | "none";
  missedRuns?: "skip" | "runOnce" | "runAll";
  missedRunsMax?: number;
  budget?: { maxCostUsd?: number; maxTokens?: number };
  notify?: "never" | "onError" | "always";
}

export interface BinaryRef {
  id: string;
  fileName?: string;
  mimeType: string;
  fileSize: number;
  fileExtension?: string;
  directory?: string;
  /** Base64, only for small files (< 64 KB). */
  data?: string;
}

export interface PairedItem {
  item: number;
  input?: number;
}

export interface ItemError {
  message: string;
  description?: string;
  node: string;
}

export interface Item {
  json: Record<string, unknown>;
  binary?: Record<string, BinaryRef>;
  pairedItem?: PairedItem | PairedItem[];
  error?: ItemError;
}

export interface WorkflowFile {
  schemaVersion: 1;
  id: string;
  name: string;
  active: boolean;
  nodes: WorkflowNode[];
  connections: Connections;
  settings: WorkflowSettings;
  staticData: Record<string, unknown>;
  pinData: Record<string, Item[]>;
  tags: string[];
  versionId: string;
  createdAt: string;
  updatedAt: string;
  meta: { builtWith?: "pi"; templateId?: string; builderSessionId?: string; projectCwd?: string; importedFrom?: "n8n" };
}

export type IssueSeverity = "error" | "warning";

export type IssueCode =
  | "schema"
  | "project_not_trusted"
  | "duplicate_node_name"
  | "unknown_node_type"
  | "dangling_connection"
  | "invalid_parameter"
  | "missing_required"
  | "missing_credential"
  | "missing_agent_profile"
  | "subnode_unconnected"
  | "subnode_cardinality"
  | "no_trigger"
  | "webhook_path_conflict"
  | "unreachable_node"
  | "expression_syntax"
  | "untrusted_input_to_privileged_agent"
  | "public_input_to_remote_agent"
  | "subagents_disabled";

export interface Issue {
  nodeName?: string;
  parameter?: string;
  severity: IssueSeverity;
  code: IssueCode;
  message: string;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const EMPTY_USAGE: Usage = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export interface NodeError {
  name: string;
  message: string;
  description?: string;
  code?: string;
  itemIndex?: number;
  httpCode?: number;
  stack?: string;
}

export type NodeRunStatus = "success" | "error" | "canceled" | "waiting" | "running";

export interface NodeRunSource {
  previousNode: string;
  previousNodeOutput?: number;
  previousNodeRun?: number;
}

export interface NodeRunHint {
  message: string;
  type: "info" | "warning";
}

export interface NodeRun {
  startTime: number;
  executionTime: number;
  executionStatus: NodeRunStatus;
  source: (NodeRunSource | null)[];
  data?: { main: (Item[] | null)[] };
  error?: NodeError;
  hints?: NodeRunHint[];
  metadata?: {
    agentRuns?: { itemIndex: number; sessionId: string }[];
    subExecutionId?: string;
    tries?: number;
    pinned?: boolean;
    disabled?: boolean;
    /** Code: console.log / print lines (≤ 200, each ≤ 2 KB). */
    console?: string[];
  };
}

export type RunData = Record<string, NodeRun[]>;

export type ExecutionMode = "manual" | "trigger" | "webhook" | "retry" | "integrated" | "error" | "builder_test" | "evaluation";

export type ExecutionStatus = "new" | "running" | "waiting" | "success" | "error" | "canceled" | "crashed";

export type CustomData = Record<string, string>;

export interface ExecutionSummary {
  id: string;
  workflowId: string;
  workflowName: string;
  workflowVersionId: string;
  mode: ExecutionMode;
  status: ExecutionStatus;
  triggerNode?: string;
  createdAt: string;
  startedAt?: string;
  stoppedAt?: string;
  waitTill?: string;
  durationMs?: number;
  retryOf?: string;
  retrySuccessId?: string;
  parentExecutionId?: string;
  costUsd: number;
  tokens: Usage;
  errorMessage?: string;
  errorNode?: string;
  customData?: CustomData;
}

export interface AgentRunRecord {
  executionId: string;
  nodeName: string;
  runIndex: number;
  itemIndex: number;
  sessionId: string;
  sessionPath?: string;
  agentProfile?: string;
  provider?: string;
  modelId?: string;
  status: "running" | "success" | "error" | "canceled";
  costUsd: number;
  tokensInput: number;
  tokensOutput: number;
  startedAt: string;
  stoppedAt?: string;
}

export type ExecutionEvent =
  | { type: "execution_started"; executionId: string; workflowId: string; mode: ExecutionMode; startedAt: string }
  | { type: "node_started"; executionId: string; workflowId: string; node: string; runIndex: number; startedAt: number }
  | { type: "node_progress"; executionId: string; workflowId: string; node: string; runIndex: number; progress: NodeProgressEvent }
  | {
      type: "node_finished";
      executionId: string;
      workflowId: string;
      node: string;
      runIndex: number;
      status: NodeRunStatus;
      itemCounts: number[];
      executionTime: number;
      error?: NodeError;
    }
  | { type: "execution_waiting"; executionId: string; workflowId: string; waitTill?: string; reason: string }
  | {
      type: "execution_finished";
      executionId: string;
      workflowId: string;
      status: ExecutionStatus;
      stoppedAt: string;
      costUsd: number;
      error?: NodeError;
    }
  | { type: "queue_changed"; length: number }
  /** The builder proposed something for this workflow, or its proposal went (10 §4); proposalId null = none. */
  | { type: "builder_proposal"; workflowId: string; proposalId: string | null };

export type NodeProgressEvent =
  | { kind: "agent_session"; itemIndex: number; sessionId: string }
  | {
      kind: "agent_run";
      itemIndex: number;
      sessionId: string;
      sessionPath: string;
      status: AgentRunRecord["status"];
      provider?: string;
      modelId?: string;
      costUsd: number;
      tokensInput: number;
      tokensOutput: number;
      startedAt: string;
      stoppedAt?: string;
    }
  | { kind: "agent_text"; itemIndex: number; text: string }
  | { kind: "agent_delta"; itemIndex: number; delta: string }
  | { kind: "agent_tool"; itemIndex: number; toolName: string; phase: "start" | "end" }
  | { kind: "cost"; costUsd: number; tokens: Usage }
  | { kind: "resolved_profile"; profile: Record<string, unknown> }
  | { kind: "hint"; message: string };
