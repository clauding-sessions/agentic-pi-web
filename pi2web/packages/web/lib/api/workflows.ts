// [agentic-fork] Browser calls of the workflow API (08-api.md). Errors keep the route's `code`.

import type { CredentialTypeDescription } from "@/lib/workflows/credentials/types";
import type { NodeTypeDescription } from "@/lib/workflows/node-types";
import type { AgentRunRecord, ExecutionEvent, ExecutionStatus, ExecutionSummary, Issue, RunData, WorkflowFile } from "@/lib/workflows/types";
import type { ServerPorts } from "@/lib/workflows/client/ports";
import type { WorkflowDiff } from "@/lib/workflows/builder/proposal";
import type { InsightsReport } from "@/lib/workflows/insights";
import type { EvaluationResult, EvaluationRow, EvaluationRunSummary } from "@/lib/workflows/evaluations";

export class WorkflowApiError extends Error {
  constructor(message: string, readonly code: string, readonly status: number, readonly details?: unknown) {
    super(message);
    this.name = "WorkflowApiError";
  }
}

async function request<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const response = await fetch(path, {
    ...rest,
    headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...(rest.headers ?? {}) },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  });
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => ({})) as { error?: string; code?: string; details?: unknown };
  if (!response.ok) throw new WorkflowApiError(body.error ?? response.statusText, body.code ?? "http_error", response.status, body.details);
  return body as T;
}

export interface GlobalSettings {
  timezone: string;
  publicUrl?: string;
  maxConcurrentExecutions: number;
  maxQueueLength: number;
  maxExecutionTimeout: number;
  pruneMaxAgeDays: number;
  pruneMaxCount: number;
  versionsMaxPerWorkflow: number;
  pruneAgentSessions: boolean;
  providerRateLimits: Record<string, { requestsPerMinute: number }>;
  showWorkflowSessionsInSidebar: boolean;
  /** Agent nodes' pi processes at once; a start over it waits within the node's time limit. */
  maxAgentProcesses: number;
}

export interface AuditEntry {
  id: number;
  at: string;
  action: string;
  workflowId?: string;
  executionId?: string;
  credentialId?: string;
  details?: unknown;
}

/** The builder's open proposal (08 §7). */
export interface BuilderProposal {
  id: string;
  summary: string;
  workflow: WorkflowFile;
  diff: WorkflowDiff;
  issues: Issue[];
  baseVersionId: string;
  createdAt: string;
}

export interface WorkflowListItem {
  id: string;
  name: string;
  active: boolean;
  tags: string[];
  triggerTypes: string[];
  updatedAt: string;
  versionId: string;
  issueCount: number;
  lastExecution?: { id: string; status: ExecutionStatus; startedAt: string };
  cost7dUsd: number;
  activationError?: string;
  scope: "global" | "project";
  projectCwd?: string;
}

export interface WorkflowPluginInfo {
  name: string;
  version: string;
  dir: string;
  namespace?: string;
  nodeTypes: string[];
  credentialTypes: string[];
  errors: string[];
  origin?: "bundled" | "package";
  source?: string;
}

export interface WorkflowProjectFolder {
  cwd: string;
  addedAt: string;
  trusted: boolean;
  workflows: number;
}

export interface ActivationState {
  active: boolean;
  error?: string;
  issues?: Issue[];
  webhookUrls?: string[];
  nextRunAt?: string;
}

export interface ManagerState {
  status: string;
  lockOwnerPid?: number;
}

export interface WorkflowResponse {
  workflow: WorkflowFile;
  issues: Issue[];
  scope?: "global" | "project";
  projectCwd?: string;
  activation: ActivationState;
  manager?: ManagerState;
  webhookBaseUrl?: string;
  /** Nodes that need a public link while there is no public address (T9.4/7). */
  unreachableNodes?: string[];
  testWebhook?: { path: string; expiresAt: string };
}

export interface AgentCatalogEntry {
  name: string;
  displayName: string;
  description: string;
  color?: string;
  scope: string;
  model?: string;
  thinking?: string;
  skills?: string[];
  mcp: boolean;
  tools: string[];
}

export interface CredentialListItem {
  id: string;
  name: string;
  type: string;
  createdAt: string;
  updatedAt: string;
  usedBy: { workflowId: string; name: string }[];
}

export interface HealthState {
  status: string;
  lockOwnerPid?: number;
  running?: number;
  queued?: number;
  credentialKey?: string;
  unprotectedHost?: string;
}


export interface ExecutionDetail {
  execution: ExecutionSummary;
  workflow?: WorkflowFile;
  runData?: RunData;
  agentRuns: AgentRunRecord[];
}

export interface ExecutionPage {
  items: ExecutionSummary[];
  nextCursor: string | null;
  running: number;
  queued: number;
}

export const workflowApi = {
  list: (params: { q?: string; sort?: string } = {}) => {
    const search = new URLSearchParams(Object.entries(params).filter(([, value]) => value) as [string, string][]);
    return request<{ items: WorkflowListItem[] }>(`/api/workflows${search.size ? `?${search}` : ""}`);
  },
  create: (name?: string, workflow?: Partial<WorkflowFile>, projectCwd?: string) => request<WorkflowResponse>("/api/workflows", { method: "POST", json: { ...(name ? { name } : {}), ...(workflow ? { workflow } : {}), ...(projectCwd ? { scope: "project", projectCwd } : {}) } }),
  projects: () => request<{ projects: WorkflowProjectFolder[] }>("/api/workflows/projects"),
  plugins: () => request<{ plugins: WorkflowPluginInfo[]; registryErrors: { source: string; message: string }[] }>("/api/workflows/plugins"),
  reloadPlugins: () => request<{ plugins: WorkflowPluginInfo[]; registryErrors: { source: string; message: string }[] }>("/api/workflows/plugins", { method: "POST", json: {} }),
  addProject: (cwd: string, trust = false) => request<{ projects: WorkflowProjectFolder[] }>("/api/workflows/projects", { method: "POST", json: { cwd, ...(trust ? { trust: true } : {}) } }),
  removeProject: (cwd: string) => request<{ projects: WorkflowProjectFolder[] }>("/api/workflows/projects", { method: "DELETE", json: { cwd } }),
  get: (id: string) => request<WorkflowResponse>(`/api/workflows/${encodeURIComponent(id)}`),
  save: (workflow: WorkflowFile, versionId: string, source: "editor" | "restore" = "editor") => request<WorkflowResponse>(`/api/workflows/${encodeURIComponent(workflow.id)}`, { method: "PUT", json: { workflow, versionId, source } }),
  remove: (id: string) => request<undefined>(`/api/workflows/${encodeURIComponent(id)}`, { method: "DELETE" }),
  duplicate: (id: string) => request<WorkflowFile>(`/api/workflows/${encodeURIComponent(id)}/duplicate`, { method: "POST", json: {} }),
  run: (id: string, body: { workflow?: WorkflowFile; triggerNode?: string; destinationNode?: string; previousExecutionId?: string }) =>
    request<{ executionId: string }>(`/api/workflows/${encodeURIComponent(id)}/run`, { method: "POST", json: body }),
  validate: (workflow: WorkflowFile) => request<{ issues: Issue[]; ports?: ServerPorts }>("/api/workflows/validate", { method: "POST", json: { workflow } }),
  nodeTypes: () => request<{ nodeTypes: NodeTypeDescription[]; registryErrors: { source: string; message: string }[] }>("/api/workflows/node-types"),
  nodeOptions: (method: string, nodeType: string, parameters: Record<string, unknown>, cwd?: string) =>
    request<{ options: { name: string; value: string; description?: string }[] }>("/api/workflows/node-options", { method: "POST", json: { method, nodeType, parameters, ...(cwd ? { cwd } : {}) } }),
  agents: (cwd?: string) => request<{ profiles: AgentCatalogEntry[] }>(`/api/workflows/agents${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`),
  saveAgentProfile: (body: { scope: "global" | "project"; cwd?: string; profile: Record<string, unknown> }) =>
    request<{ profile: { name: string; scope: string } }>("/api/workflows/agents", { method: "POST", json: body }),
  executions: (params: { workflowId?: string; status?: string; mode?: string; from?: string; customKey?: string; customValue?: string; cursor?: string; limit?: number } = {}) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== "") search.set(key, String(value));
    return request<ExecutionPage>(`/api/workflows/executions${search.size ? `?${search}` : ""}`);
  },
  execution: (id: string) => request<ExecutionDetail>(`/api/workflows/executions/${encodeURIComponent(id)}?includeData=1`),
  retryExecution: (id: string, useCurrentWorkflow: boolean) => request<{ executionId: string }>(`/api/workflows/executions/${encodeURIComponent(id)}/retry`, { method: "POST", json: { useCurrentWorkflow } }),
  resumeExecution: (id: string, data?: Record<string, unknown>) => request<{ status: string }>(`/api/workflows/executions/${encodeURIComponent(id)}/resume`, { method: "POST", json: data ? { data } : {} }),
  stopExecution: (id: string) => request<{ status: ExecutionStatus }>(`/api/workflows/executions/${encodeURIComponent(id)}/stop`, { method: "POST", json: {} }),
  deleteExecutions: (ids: string[]) => request<{ deleted: number }>("/api/workflows/executions", { method: "DELETE", json: { ids } }),
  activate: (id: string, active: boolean) => request<{ activation: ActivationState }>(`/api/workflows/${encodeURIComponent(id)}/activate`, { method: "POST", json: { active } }),
  listenTestWebhook: (id: string, nodeName: string, workflow: WorkflowFile) =>
    request<{ testUrl: string; expiresAt: string }>(`/api/workflows/${encodeURIComponent(id)}/test-webhook`, { method: "POST", json: { nodeName, workflow } }),
  builderSession: (id: string) => request<{ sessionId?: string }>(`/api/workflows/${encodeURIComponent(id)}/builder`),
  sendBuilder: (id: string, body: { message: string; provider?: string; modelId?: string }) =>
    request<{ sessionId: string; created: boolean }>(`/api/workflows/${encodeURIComponent(id)}/builder`, { method: "POST", json: body }),
  builderProposal: (id: string) => request<{ proposal?: BuilderProposal }>(`/api/workflows/${encodeURIComponent(id)}/builder/proposal`),
  acceptProposal: (id: string, proposalId: string, versionId: string, nodeNames?: string[]) =>
    request<WorkflowResponse>(`/api/workflows/${encodeURIComponent(id)}/builder/proposal/${encodeURIComponent(proposalId)}`, { method: "POST", json: { action: "accept", versionId, ...(nodeNames ? { nodeNames } : {}) } }),
  rejectProposal: (id: string, proposalId: string) =>
    request<undefined>(`/api/workflows/${encodeURIComponent(id)}/builder/proposal/${encodeURIComponent(proposalId)}`, { method: "POST", json: { action: "reject" } }),
  putBuilderDraft: (workflow: WorkflowFile) => request<undefined>(`/api/workflows/${encodeURIComponent(workflow.id)}/builder/draft`, { method: "PUT", json: { workflow } }),
  stopTestWebhook: (id: string) => request<undefined>(`/api/workflows/${encodeURIComponent(id)}/test-webhook`, { method: "DELETE" }),
  credentials: (type?: string) => request<{ items: CredentialListItem[]; keyStatus: string }>(`/api/workflows/credentials${type ? `?type=${encodeURIComponent(type)}` : ""}`),
  credentialTypes: () => request<{ types: CredentialTypeDescription[]; oauthRedirectUrl?: string }>("/api/workflows/credential-types"),
  credential: (id: string) => request<{ id: string; name: string; type: string; data: Record<string, unknown> }>(`/api/workflows/credentials/${encodeURIComponent(id)}`),
  createCredential: (body: { name: string; type: string; data: Record<string, unknown> }) => request<{ id: string; name: string; type: string }>("/api/workflows/credentials", { method: "POST", json: body }),
  updateCredential: (id: string, body: { name?: string; data?: Record<string, unknown> }) => request<{ id: string; name: string; type: string }>(`/api/workflows/credentials/${encodeURIComponent(id)}`, { method: "PUT", json: body }),
  deleteCredential: (id: string, force = false) => request<undefined>(`/api/workflows/credentials/${encodeURIComponent(id)}${force ? "?force=1" : ""}`, { method: "DELETE" }),
  testCredential: (id: string) => request<{ ok: boolean; message: string }>(`/api/workflows/credentials/${encodeURIComponent(id)}/test`, { method: "POST", json: {} }),
  previewExpression: (body: { workflow: WorkflowFile; nodeName: string; expression: string; itemIndex?: number; runData?: RunData }) =>
    request<{ ok: true; value: unknown; type: string } | { ok: false; error: string }>("/api/workflows/expression/preview", { method: "POST", json: body }),
  health: () => request<HealthState>("/api/workflows/health"),
  timezones: (): string[] => {
    try {
      return (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    } catch {
      return [];
    }
  },
  globalSettings: () => request<GlobalSettings>("/api/workflows/settings"),
  saveGlobalSettings: (settings: Partial<GlobalSettings>) => request<GlobalSettings>("/api/workflows/settings", { method: "PUT", json: settings }),
  prune: () => request<{ executions: number; versions: number; audit: number; sessions: number }>("/api/workflows/prune", { method: "POST", json: {} }),
  backup: (target: string, binary: boolean) => request<{ manifest: { folders: string[]; migrations: number[] } }>("/api/workflows/backup", { method: "POST", json: { target, binary } }),
  audit: (params: { action?: string; before?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.action) search.set("action", params.action);
    if (params.before) search.set("before", String(params.before));
    return request<{ items: AuditEntry[] }>(`/api/workflows/audit${search.size ? `?${search}` : ""}`);
  },
  importWorkflow: (json: unknown) => request<WorkflowResponse & { warnings: string[] }>("/api/workflows/import", { method: "POST", json: { workflow: json } }),
  version: (id: string, versionId: string) => request<{ workflow: WorkflowFile; source: string; createdAt: string }>(`/api/workflows/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`),
  versions: (id: string) => request<{ items: { versionId: string; createdAt: string; source: string; nodeCount: number }[] }>(`/api/workflows/${encodeURIComponent(id)}/versions`),
  variables: () => request<{ items: { key: string; value: string; updatedAt?: string }[] }>("/api/workflows/variables"),
  saveVariables: (items: { key: string; value: string }[]) => request<{ items: { key: string; value: string }[] }>("/api/workflows/variables", { method: "PUT", json: { items } }),
  // [agentic-fork] P6: insights, templates, evaluations.
  insights: (params: { from: string; to: string; workflowId?: string }) => {
    const search = new URLSearchParams({ from: params.from, to: params.to, ...(params.workflowId ? { workflowId: params.workflowId } : {}) });
    return request<InsightsReport>(`/api/workflows/insights?${search}`);
  },
  /** The workflow as a JSON file, for a download link. */
  exportUrl: (id: string, format: "n8n" | "pi") => `/api/workflows/${encodeURIComponent(id)}/export?format=${format}`,
  templates: () => request<{ templates: TemplateSummary[] }>("/api/workflows/templates"),
  useTemplate: (templateId: string, name?: string) => request<WorkflowResponse>(`/api/workflows/templates/${encodeURIComponent(templateId)}`, { method: "POST", json: name ? { name } : {} }),
  dataset: (id: string) => request<{ rows: EvaluationRow[]; updatedAt?: string }>(`/api/workflows/${encodeURIComponent(id)}/evaluations/dataset`),
  saveDataset: (id: string, rows: unknown) => request<{ rows: EvaluationRow[]; updatedAt: string }>(`/api/workflows/${encodeURIComponent(id)}/evaluations/dataset`, { method: "PUT", json: { rows } }),
  evaluationRuns: (id: string) => request<{ runs: EvaluationRunSummary[] }>(`/api/workflows/${encodeURIComponent(id)}/evaluations`),
  startEvaluation: (id: string) => request<{ runId: string }>(`/api/workflows/${encodeURIComponent(id)}/evaluations`, { method: "POST", json: {} }),
  evaluationRun: (id: string, runId: string) => request<{ run: EvaluationRunSummary & { results: EvaluationResult[] } }>(`/api/workflows/${encodeURIComponent(id)}/evaluations/runs/${encodeURIComponent(runId)}`),
  cancelEvaluation: (id: string, runId: string) => request<{ canceled: boolean }>(`/api/workflows/${encodeURIComponent(id)}/evaluations/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", json: {} }),
  deleteEvaluationRun: (id: string, runId: string) => request<undefined>(`/api/workflows/${encodeURIComponent(id)}/evaluations/runs/${encodeURIComponent(runId)}`, { method: "DELETE" }),
};

export interface TemplateSummary {
  id: string;
  name: string;
  description: string;
  category: "agents" | "triggers" | "forms" | "quality";
  nodeTypes: string[];
  nodeCount: number;
}

/** Live execution events; returns the closer. EventSource reconnects on its own. */
export function subscribeExecutions(filter: { executionId?: string; workflowId?: string }, onEvent: (event: ExecutionEvent) => void): () => void {
  if (typeof EventSource === "undefined") return () => {};
  const search = new URLSearchParams(Object.entries(filter).filter(([, value]) => value) as [string, string][]);
  const source = new EventSource(`/api/workflows/executions/events${search.size ? `?${search}` : ""}`);
  source.onmessage = (message) => {
    try {
      const event = JSON.parse(message.data) as ExecutionEvent | { type: "heartbeat" | "connected" };
      if (event.type !== "heartbeat" && event.type !== "connected") onEvent(event as ExecutionEvent);
    } catch {
      // ignore malformed frames
    }
  };
  return () => source.close();
}

/** Where a run's stored file is read; `download` asks for it as an attachment. */
export function executionBinaryUrl(binaryId: string, download: boolean): string {
  const execution = binaryId.split(".")[0];
  return `/api/workflows/executions/${encodeURIComponent(execution)}/binary/${encodeURIComponent(binaryId)}${download ? "?download=1" : ""}`;
}

/** The first `bytes` of a stored text file, for a preview; empty when it cannot be read. */
export async function readExecutionBinaryStart(binaryId: string, bytes: number): Promise<string> {
  const response = await fetch(executionBinaryUrl(binaryId, false), { headers: { Range: `bytes=0-${bytes}` } });
  return response.ok ? response.text() : "";
}
