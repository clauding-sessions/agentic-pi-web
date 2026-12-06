// The subagent requests' shapes (protocol.ts names the requests): the tools'
// calls and answers, a child run's outcome and usage, a report for the parent.

/** A background subagent's report for its parent (pi's sendMessage). */
export interface SubagentReport {
  customType: string;
  content: string;
  details: Record<string, unknown>;
}

/** One model's usage in a child run, summed (pi's Usage). */
export interface SubagentUsage {
  provider: string;
  model: string;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number } };
}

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
