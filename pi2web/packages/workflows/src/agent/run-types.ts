// What a Pi Agent node run is given (AgentRunOptions) and what its output item holds.

import type { ExecuteContext } from "../node-types.ts";
import type { Usage } from "../types.ts";
import type { AgentPlan } from "./plan.ts";

/** The `json` of the output item. */
export interface PiAgentOutput {
  text: string;
  structured?: unknown;
  sessionId: string;
  sessionPath: string;
  sessionUrl: string;
  agentProfile?: string;
  model: { provider: string; modelId: string; thinkingLevel?: string } | null;
  usedFallback?: { provider: string; modelId: string };
  stopReason: "stop" | "maxTurns" | "aborted" | "error";
  turns: number;
  toolCalls: number;
  tokens: Usage;
  costUsd: number | null;
  durationMs: number;
  writtenFiles?: { path: string; operation: "write" | "edit" }[];
  subagents?: { sessionId: string; profile: string; status: string; costUsd: number | null }[];
  worktreePath?: string;
  worktreeBranch?: string;
  worktreeRemoved?: boolean;
  worktreePatch?: string;
  memoryKey?: string;
  transcript?: unknown[];
  hints?: string[];
}

export interface AgentRunOptions {
  ctx: ExecuteContext;
  itemIndex: number;
  plan: AgentPlan;
  prompt: string;
  images: { type: "image"; data: string; mimeType: string }[];
  limits: { maxTurns: number; timeoutMs: number; maxCostUsd?: number; maxTokens?: number };
  /** How long the session stays open after the run (06 §3); undefined: Pi2Web's idle timeout. */
  keepSessionAliveMs?: number;
  dialogPolicy: "cancel" | "fail";
  waitForSubagents: boolean;
  includeWrittenFiles: boolean;
  includeTranscript: "none" | "final" | "messages";
  sessionMode: "new" | "persistent" | "forkTemplate";
  memoryKey: string;
  templateSessionId?: string;
  keepSessionOnConfigChange: boolean;
  worktreeCleanup: "always" | "onSuccess" | "never";
}
