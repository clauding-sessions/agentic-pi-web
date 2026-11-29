// [agentic-fork] Structural schema of a workflow file (01-data-model.md §2.3) and the
// helpers that build and normalize one.

import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { newId } from "./ids";
import type { Issue, WorkflowFile, WorkflowNode, WorkflowSettings } from "./types";
import { CONNECTION_TYPES, WORKFLOW_SCHEMA_VERSION } from "./types";

const Json = Type.Unknown();

const ConnectionSchema = Type.Object({
  node: Type.String({ minLength: 1 }),
  type: Type.Union(CONNECTION_TYPES.map((type) => Type.Literal(type))),
  index: Type.Integer({ minimum: 0 }),
});

const NodeSchema = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 64 }),
  name: Type.String({ minLength: 1, maxLength: 128 }),
  type: Type.String({ minLength: 1, maxLength: 128 }),
  typeVersion: Type.Integer({ minimum: 1 }),
  position: Type.Tuple([Type.Number(), Type.Number()]),
  parameters: Type.Record(Type.String(), Json),
  credentials: Type.Optional(Type.Record(Type.String(), Type.Object({ id: Type.String(), name: Type.String() }))),
  disabled: Type.Optional(Type.Boolean()),
  notes: Type.Optional(Type.String()),
  notesInFlow: Type.Optional(Type.Boolean()),
  retryOnFail: Type.Optional(Type.Boolean()),
  maxTries: Type.Optional(Type.Integer({ minimum: 2, maximum: 10 })),
  waitBetweenTries: Type.Optional(Type.Integer({ minimum: 0, maximum: 300_000 })),
  onError: Type.Optional(Type.Union([
    Type.Literal("stopWorkflow"),
    Type.Literal("continueRegularOutput"),
    Type.Literal("continueErrorOutput"),
  ])),
  executeOnce: Type.Optional(Type.Boolean()),
  alwaysOutputData: Type.Optional(Type.Boolean()),
  webhookId: Type.Optional(Type.String()),
});

const SettingsSchema = Type.Object({
  timezone: Type.Optional(Type.String()),
  errorWorkflow: Type.Optional(Type.String()),
  executionTimeout: Type.Optional(Type.Integer({ minimum: -1, maximum: 86_400 })),
  saveDataSuccessExecution: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("none")])),
  saveDataErrorExecution: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("none")])),
  saveManualExecutions: Type.Optional(Type.Boolean()),
  saveExecutionProgress: Type.Optional(Type.Boolean()),
  autoResumeCrashed: Type.Optional(Type.Boolean()),
  concurrency: Type.Optional(Type.Integer({ minimum: 1, maximum: 32 })),
  callerPolicy: Type.Optional(Type.Union([Type.Literal("any"), Type.Literal("none")])),
  missedRuns: Type.Optional(Type.Union([Type.Literal("skip"), Type.Literal("runOnce"), Type.Literal("runAll")])),
  missedRunsMax: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
  budget: Type.Optional(Type.Object({
    maxCostUsd: Type.Optional(Type.Number({ minimum: 0 })),
    maxTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  })),
  notify: Type.Optional(Type.Union([Type.Literal("never"), Type.Literal("onError"), Type.Literal("always")])),
});

const ItemSchema = Type.Object({
  json: Type.Record(Type.String(), Json),
  binary: Type.Optional(Type.Record(Type.String(), Json)),
  pairedItem: Type.Optional(Json),
  error: Type.Optional(Json),
});

export const WorkflowFileSchema = Type.Object({
  schemaVersion: Type.Literal(WORKFLOW_SCHEMA_VERSION),
  id: Type.String({ minLength: 1, maxLength: 64 }),
  name: Type.String({ minLength: 1, maxLength: 128 }),
  active: Type.Boolean(),
  nodes: Type.Array(NodeSchema, { maxItems: 1000 }),
  connections: Type.Record(Type.String(), Type.Record(Type.String(), Type.Array(Type.Union([Type.Array(ConnectionSchema), Type.Null()])))),
  settings: SettingsSchema,
  staticData: Type.Record(Type.String(), Json),
  pinData: Type.Record(Type.String(), Type.Array(ItemSchema)),
  tags: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 50 }),
  versionId: Type.String({ minLength: 1 }),
  createdAt: Type.String(),
  updatedAt: Type.String(),
  meta: Type.Record(Type.String(), Json),
});

export type WorkflowFileShape = Static<typeof WorkflowFileSchema>;

export const DEFAULT_SETTINGS: Readonly<Required<Pick<WorkflowSettings,
  "executionTimeout" | "saveDataSuccessExecution" | "saveDataErrorExecution" | "saveManualExecutions"
  | "saveExecutionProgress" | "autoResumeCrashed" | "callerPolicy" | "missedRuns" | "missedRunsMax" | "notify">>> = Object.freeze({
  executionTimeout: -1,
  saveDataSuccessExecution: "all",
  saveDataErrorExecution: "all",
  saveManualExecutions: true,
  saveExecutionProgress: true,
  autoResumeCrashed: false,
  callerPolicy: "any",
  missedRuns: "runOnce",
  missedRunsMax: 10,
  notify: "onError",
});

export function effectiveSettings(settings: WorkflowSettings): WorkflowSettings & typeof DEFAULT_SETTINGS {
  return { ...DEFAULT_SETTINGS, ...settings };
}

/** Structural errors (blocks saving: 422 validation_failed). */
export function checkWorkflowStructure(value: unknown): Issue[] {
  if (Value.Check(WorkflowFileSchema, value)) return [];
  const issues: Issue[] = [];
  for (const error of Value.Errors(WorkflowFileSchema, value)) {
    issues.push({ severity: "error", code: "schema", message: `${error.instancePath || "/"}: ${error.message}` });
    if (issues.length >= 20) break;
  }
  return issues;
}

export function isWorkflowFile(value: unknown): value is WorkflowFile {
  return Value.Check(WorkflowFileSchema, value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Builds a complete workflow file from a partial one (POST, import), filling defaults.
 * Unknown top-level keys are dropped; node fields are kept as given and checked afterwards.
 */
export function buildWorkflowFile(partial: Partial<WorkflowFile> & Record<string, unknown>, now = new Date()): WorkflowFile {
  const stamp = now.toISOString();
  const nodes = Array.isArray(partial.nodes)
    ? partial.nodes.map((node) => normalizeNode(node as unknown as Record<string, unknown>))
    : [];
  return {
    schemaVersion: WORKFLOW_SCHEMA_VERSION,
    id: typeof partial.id === "string" && partial.id ? partial.id : newId(),
    name: typeof partial.name === "string" && partial.name.trim() ? partial.name.trim().slice(0, 128) : "My workflow",
    active: false,
    nodes,
    connections: isRecord(partial.connections) ? (partial.connections as WorkflowFile["connections"]) : {},
    settings: isRecord(partial.settings) ? (partial.settings as WorkflowSettings) : {},
    staticData: isRecord(partial.staticData) ? partial.staticData : {},
    pinData: isRecord(partial.pinData) ? (partial.pinData as WorkflowFile["pinData"]) : {},
    tags: normalizeTags(partial.tags),
    versionId: newId(),
    createdAt: typeof partial.createdAt === "string" ? partial.createdAt : stamp,
    updatedAt: stamp,
    meta: isRecord(partial.meta) ? (partial.meta as WorkflowFile["meta"]) : {},
  };
}

export function normalizeNode(raw: Record<string, unknown>): WorkflowNode {
  const position = Array.isArray(raw.position) && raw.position.length === 2
    && raw.position.every((value) => typeof value === "number" && Number.isFinite(value))
    ? [raw.position[0] as number, raw.position[1] as number] as [number, number]
    : [0, 0] as [number, number];
  return {
    ...(raw as unknown as WorkflowNode),
    id: typeof raw.id === "string" && raw.id ? raw.id : newId(),
    typeVersion: typeof raw.typeVersion === "number" ? raw.typeVersion : 1,
    position,
    parameters: isRecord(raw.parameters) ? (raw.parameters as WorkflowNode["parameters"]) : {},
  };
}

/** Free tags, unique case-insensitively, first spelling wins. */
export function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const tag of value) {
    if (typeof tag !== "string") continue;
    const trimmed = tag.trim().slice(0, 64);
    if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    tags.push(trimmed);
  }
  return tags.slice(0, 50);
}
