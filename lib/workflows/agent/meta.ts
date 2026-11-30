// [agentic-fork] The workflow-run entry an agent node writes into its Pi session (06-pi-agent.md §5.1).
// Client-safe: no Node imports.

export const WORKFLOW_RUN_META_TYPE = "pi-web:workflow-run";

/** What a workflow agent may delegate (06 §5.2); enforced when a subagent starts. */
export interface SubagentOverride {
  model?: string;
  thinking?: string;
  maxTurns?: number;
  isolation?: "off" | "worktree";
  runInBackground?: boolean;
}

export interface SubagentPolicy {
  mode: "none" | "allowed" | "all";
  /** Profile names (mode "allowed"). */
  allowed: string[];
  overrides: Record<string, SubagentOverride>;
}

/** A sub-workflow the agent may call as a tool (06 §5.3 pi.workflowTool). */
export interface WorkflowToolSpec {
  name: string;
  description: string;
  workflowId: string;
  inputSchema?: Record<string, unknown>;
  timeoutMs: number;
}

/**
 * The subagent resource snapshot (lib/subagents.ts SubagentResourceSnapshot) plus the selection of
 * MCP servers and their exposure, `ext:` tool selectors resolved when the session starts, and
 * whether the project's context files load (06 §5.1).
 */
export interface WorkflowResourceSnapshot {
  version: 1;
  skills?: string[];
  extensions?: string[];
  appendSystemPrompt: string[];
  tools: string[];
  loadSkills: boolean;
  loadExtensions: boolean;
  codemode?: true;
  mcp?: true;
  allExtensionTools?: true;
  exactSystemPrompt?: string;
  /** Missing = every server in mcp.json. */
  mcpServers?: string[];
  mcpExposure?: "direct" | "toolSearch" | "codemode";
  extensionToolSelectors?: string[];
  disallowedExtensionToolSelectors?: string[];
}

export interface WorkflowRunMetadata {
  version: 1;
  workflowId: string;
  workflowName: string;
  executionId: string;
  nodeId: string;
  nodeName: string;
  runIndex: number;
  itemIndex: number;
  agentProfile?: string;
  profileHash: string;
  createdAt: string;
  memoryKey?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  /** Missing: a session with Pi Web's own resources (no profile, no resource sub-nodes). */
  resourceSnapshot?: WorkflowResourceSnapshot;
  subagentPolicy?: SubagentPolicy;
  workflowTools?: WorkflowToolSpec[];
}

/** The workflow-run entry of a session, wherever it sits (a persistent session has several). */
export function readWorkflowRunMetadata(entries: readonly unknown[]): WorkflowRunMetadata | null {
  let found: WorkflowRunMetadata | null = null;
  for (const entry of entries) {
    if (!isRecord(entry) || entry.type !== "custom" || entry.customType !== WORKFLOW_RUN_META_TYPE) continue;
    const data = entry.data;
    if (!isRecord(data) || data.version !== 1 || typeof data.workflowId !== "string") continue;
    // The first entry defines the session's resources; later runs of a persistent session keep them.
    found ??= data as unknown as WorkflowRunMetadata;
  }
  return found;
}

export interface WorkflowRelation {
  kind: "workflow";
  workflowId: string;
  workflowName: string;
  executionId: string;
  nodeName: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The relation the session list shows for a workflow run, or null. */
export function readWorkflowRelation(entries: readonly unknown[]): WorkflowRelation | null {
  for (const entry of entries) {
    if (!isRecord(entry) || entry.type !== "custom" || entry.customType !== WORKFLOW_RUN_META_TYPE) continue;
    const data = entry.data;
    if (!isRecord(data) || data.version !== 1) return null;
    if (typeof data.workflowId !== "string" || typeof data.executionId !== "string" || typeof data.nodeName !== "string") return null;
    return {
      kind: "workflow",
      workflowId: data.workflowId,
      workflowName: typeof data.workflowName === "string" ? data.workflowName : "Workflow",
      executionId: data.executionId,
      nodeName: data.nodeName,
    };
  }
  return null;
}
