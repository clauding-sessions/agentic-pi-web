// Workflow data a node sees: nodes, settings, items, binaries, errors and usage.
// Part of the plugin contract, frozen as apiVersion 1 (docs/specs/workflows/11-plugins.md): additions within
// apiVersion 1 are allowed, changes and removals need apiVersion 2. test/compat.ts fails the typecheck when it
// and Pi Web's own copy in packages/workflows/src/types.ts drift apart.

/** Progress a node reports while it runs (the Pi Agent's session, text, cost …). */
export type NodeProgressEvent = { kind: string; [key: string]: unknown };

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

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface NodeError {
  name: string;
  message: string;
  description?: string;
  code?: string;
  itemIndex?: number;
  httpCode?: number;
  stack?: string;
}

export type ExecutionMode = "manual" | "trigger" | "webhook" | "retry" | "integrated" | "error" | "builder_test" | "evaluation";

export type ExecutionStatus = "new" | "running" | "waiting" | "success" | "error" | "canceled" | "crashed";

export type CustomData = Record<string, string>;
