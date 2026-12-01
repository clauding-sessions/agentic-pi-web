// Types only. The server side of this file lives in the workflows module (T9.2); the web app needs just these shapes.

export interface EvaluationRow {
  name?: string;
  input: Record<string, unknown>;
  expected?: unknown;
}

export interface EvaluationRunSummary {
  id: string;
  workflowId: string;
  workflowVersionId: string;
  status: "running" | "success" | "error" | "canceled";
  createdAt: string;
  finishedAt?: string;
  rowCount: number;
  done: number;
  failed: number;
  metrics: Record<string, number>;
  costUsd: number;
  errorMessage?: string;
}

export interface EvaluationResult {
  rowIndex: number;
  executionId?: string;
  status: string;
  metrics: Record<string, number>;
  output?: string;
  errorMessage?: string;
}
