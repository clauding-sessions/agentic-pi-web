// The subagent requests' shapes (protocol.ts names the requests): the tools'
// calls and answers, a child run's outcome and usage, a report for the parent.
import type { UsageRecord } from "@pi2web/shared/run-usage";

/** A background subagent's report for its parent (pi's sendMessage). */
export interface SubagentReport {
  customType: string;
  content: string;
  details: Record<string, unknown>;
}

/** One model's usage in a delegated run, summed (@pi2web/shared/run-usage). */
export type SubagentUsage = UsageRecord;

/** A settled child run, read from its entries in its own pi. */
export interface SubagentRunOutcome {
  status: "completed" | "failed" | "aborted";
  result?: string;
  error?: string;
  usage: SubagentUsage[];
}

/** What the server answers a subagent tool call with: the tool's result, as the model and the page see it. */
export interface SubagentToolAnswer {
  text: string;
  details?: Record<string, unknown>;
  isError?: boolean;
}

/** The subagent tools' descriptions; `enabled: false` registers none. */
export interface SubagentToolConfig {
  enabled: boolean;
  agentDescription: string;
  subagentTypeDescription: string;
  /** A warning the session shows as it starts (a legacy extension with the same tools, T7.3/9). */
  notice?: string;
}

/** A file of an Agent call's `input_files`, its path relative to the session folder. */
export interface SubagentInputFile {
  path: string;
  content: string;
}

/** `subagent.prepare`: what a new child takes from its parent (subagent-prepare.ts). */
export interface SubagentPrepareAnswer {
  files: SubagentInputFile[];
  /** The parent's context as JSON text, for a profile with `inherit_context`. */
  context?: string;
  /** Whether the parent runs Code mode (`codemode: inherit`). */
  codemode: boolean;
}
