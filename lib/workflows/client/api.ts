// [agentic-fork] Browser calls of the workflow API (08-api.md). Errors keep the route's `code`.

import type { NodeTypeDescription } from "../node-types";
import type { AgentRunRecord, ExecutionEvent, ExecutionStatus, ExecutionSummary, Issue, RunData, WorkflowFile } from "../types";
import type { ServerPorts } from "./ports";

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
}

export interface WorkflowResponse {
  workflow: WorkflowFile;
  issues: Issue[];
  activation: { active: boolean };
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
  create: (name?: string, workflow?: Partial<WorkflowFile>) => request<WorkflowResponse>("/api/workflows", { method: "POST", json: { ...(name ? { name } : {}), ...(workflow ? { workflow } : {}) } }),
  get: (id: string) => request<WorkflowResponse>(`/api/workflows/${encodeURIComponent(id)}`),
  save: (workflow: WorkflowFile, versionId: string) => request<WorkflowResponse>(`/api/workflows/${encodeURIComponent(workflow.id)}`, { method: "PUT", json: { workflow, versionId, source: "editor" } }),
  remove: (id: string) => request<void>(`/api/workflows/${encodeURIComponent(id)}`, { method: "DELETE" }),
  duplicate: (id: string) => request<WorkflowFile>(`/api/workflows/${encodeURIComponent(id)}/duplicate`, { method: "POST", json: {} }),
  run: (id: string, body: { workflow?: WorkflowFile; triggerNode?: string; destinationNode?: string }) =>
    request<{ executionId: string }>(`/api/workflows/${encodeURIComponent(id)}/run`, { method: "POST", json: body }),
  validate: (workflow: WorkflowFile) => request<{ issues: Issue[]; ports?: ServerPorts }>("/api/workflows/validate", { method: "POST", json: { workflow } }),
  nodeTypes: () => request<{ nodeTypes: NodeTypeDescription[]; registryErrors: { source: string; message: string }[] }>("/api/workflows/node-types"),
  nodeOptions: (method: string, nodeType: string, parameters: Record<string, unknown>) =>
    request<{ options: { name: string; value: string; description?: string }[] }>("/api/workflows/node-options", { method: "POST", json: { method, nodeType, parameters } }),
  executions: (params: { workflowId?: string; status?: string; cursor?: string; limit?: number } = {}) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== "") search.set(key, String(value));
    return request<ExecutionPage>(`/api/workflows/executions${search.size ? `?${search}` : ""}`);
  },
  execution: (id: string) => request<ExecutionDetail>(`/api/workflows/executions/${encodeURIComponent(id)}?includeData=1`),
  stopExecution: (id: string) => request<{ status: ExecutionStatus }>(`/api/workflows/executions/${encodeURIComponent(id)}/stop`, { method: "POST", json: {} }),
  deleteExecutions: (ids: string[]) => request<{ deleted: number }>("/api/workflows/executions", { method: "DELETE", json: { ids } }),
  variables: () => request<{ items: { key: string; value: string; updatedAt?: string }[] }>("/api/workflows/variables"),
  saveVariables: (items: { key: string; value: string }[]) => request<{ items: { key: string; value: string }[] }>("/api/workflows/variables", { method: "PUT", json: { items } }),
};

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
