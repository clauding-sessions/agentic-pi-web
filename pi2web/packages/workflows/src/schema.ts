// Structural schema of a workflow file (01-data-model.md §2.3) and the
// helpers that build and normalize one.

import { z } from "zod";
import { newId } from "./ids.ts";
import type { Issue, WorkflowFile, WorkflowNode, WorkflowSettings } from "./types.ts";
import { CONNECTION_TYPES, WORKFLOW_SCHEMA_VERSION } from "./types.ts";

// Unknown keys stay (as typebox allowed them in Pi Web): only the known ones are checked.
const Json = z.unknown();
const int = (min: number, max?: number) => (max === undefined ? z.number().int().min(min) : z.number().int().min(min).max(max));
const text = (min = 0, max?: number) => (max === undefined ? z.string().min(min) : z.string().min(min).max(max));

const ConnectionSchema = z.looseObject({
  node: text(1),
  type: z.enum(CONNECTION_TYPES),
  index: int(0),
});

const NodeSchema = z.looseObject({
  id: text(1, 64),
  name: text(1, 128),
  type: text(1, 128),
  typeVersion: int(1),
  position: z.tuple([z.number(), z.number()]),
  parameters: z.record(z.string(), Json),
  credentials: z.record(z.string(), z.looseObject({ id: z.string(), name: z.string() })).optional(),
  disabled: z.boolean().optional(),
  notes: z.string().optional(),
  notesInFlow: z.boolean().optional(),
  retryOnFail: z.boolean().optional(),
  maxTries: int(2, 10).optional(),
  waitBetweenTries: int(0, 300_000).optional(),
  onError: z.enum(["stopWorkflow", "continueRegularOutput", "continueErrorOutput"]).optional(),
  executeOnce: z.boolean().optional(),
  alwaysOutputData: z.boolean().optional(),
  webhookId: z.string().optional(),
});

const SettingsSchema = z.looseObject({
  timezone: z.string().optional(),
  errorWorkflow: z.string().optional(),
  executionTimeout: int(-1, 86_400).optional(),
  saveDataSuccessExecution: z.enum(["all", "none"]).optional(),
  saveDataErrorExecution: z.enum(["all", "none"]).optional(),
  saveManualExecutions: z.boolean().optional(),
  saveExecutionProgress: z.boolean().optional(),
  autoResumeCrashed: z.boolean().optional(),
  concurrency: int(1, 32).optional(),
  callerPolicy: z.enum(["any", "none"]).optional(),
  missedRuns: z.enum(["skip", "runOnce", "runAll"]).optional(),
  missedRunsMax: int(1, 1000).optional(),
  budget: z.looseObject({
    maxCostUsd: z.number().min(0).optional(),
    maxTokens: int(0).optional(),
  }).optional(),
  notify: z.enum(["never", "onError", "always"]).optional(),
});

const ItemSchema = z.looseObject({
  json: z.record(z.string(), Json),
  binary: z.record(z.string(), Json).optional(),
  pairedItem: Json.optional(),
  error: Json.optional(),
});

export const WorkflowFileSchema = z.looseObject({
  schemaVersion: z.literal(WORKFLOW_SCHEMA_VERSION),
  id: text(1, 64),
  name: text(1, 128),
  active: z.boolean(),
  nodes: z.array(NodeSchema).max(1000),
  connections: z.record(z.string(), z.record(z.string(), z.array(z.array(ConnectionSchema).nullable()))),
  settings: SettingsSchema,
  staticData: z.record(z.string(), Json),
  pinData: z.record(z.string(), z.array(ItemSchema)),
  tags: z.array(text(1, 64)).max(50),
  versionId: text(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  meta: z.record(z.string(), Json),
});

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
  const result = WorkflowFileSchema.safeParse(value);
  if (result.success) return [];
  return result.error.issues.slice(0, 20).map((issue) => ({
    severity: "error" as const,
    code: "schema" as const,
    message: `/${issue.path.map(String).join("/")}: ${issue.message}`,
  }));
}

export function isWorkflowFile(value: unknown): value is WorkflowFile {
  return WorkflowFileSchema.safeParse(value).success;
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
