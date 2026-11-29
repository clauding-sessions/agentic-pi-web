// [agentic-fork] The workflow-run entry an agent node writes into its Pi session (06-pi-agent.md §5.1).
// Client-safe: no Node imports.

export const WORKFLOW_RUN_META_TYPE = "pi-web:workflow-run";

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
