// Types only. The server side of this file lives in the workflows module (T9.2); the web app needs just these shapes.

export interface InsightsTotals {
  runs: number;
  success: number;
  failed: number;
  canceled: number;
  failureRate: number;
  avgRuntimeMs: number;
  p95RuntimeMs: number;
  costUsd: number;
  tokens: number;
}

export interface InsightsReport {
  from: string;
  to: string;
  totals: InsightsTotals;
  /** The same totals for the range just before, for the trend arrows. */
  previous: InsightsTotals;
  days: { day: string; runs: number; failed: number; costUsd: number }[];
  workflows: { workflowId: string; name: string; runs: number; failed: number; avgRuntimeMs: number; costUsd: number; tokens: number }[];
  models: { provider: string; modelId: string; runs: number; costUsd: number; tokens: number }[];
  errors: { message: string; node?: string; workflowId: string; workflowName: string; count: number; lastAt: string }[];
  modes: Record<string, number>;
  builder: { sessions: number; costUsd: number; tokens: number };
}
