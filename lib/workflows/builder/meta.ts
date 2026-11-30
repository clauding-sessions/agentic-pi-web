// [agentic-fork] The builder session's entry (10-builder.md §1). Client-safe: no Node imports.

export const WORKFLOW_BUILDER_META_TYPE = "pi-web:workflow-builder";

export interface WorkflowBuilderMetadata {
  version: 1;
  workflowId: string;
  createdAt: string;
}

/** The builder's tools (10 §2), besides `read`. */
export const BUILDER_TOOL_NAMES = [
  "workflow_get",
  "node_types_list",
  "node_type_get",
  "agent_profiles_list",
  "models_list",
  "skills_list",
  "mcp_servers_list",
  "projects_list",
  "workflows_list",
  "credentials_list",
  "workflow_validate",
  "workflow_propose",
  "workflow_test_run",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readWorkflowBuilderMetadata(entries: readonly unknown[]): WorkflowBuilderMetadata | null {
  for (const entry of entries) {
    if (!isRecord(entry) || entry.type !== "custom" || entry.customType !== WORKFLOW_BUILDER_META_TYPE) continue;
    const data = entry.data;
    if (isRecord(data) && data.version === 1 && typeof data.workflowId === "string") return data as unknown as WorkflowBuilderMetadata;
  }
  return null;
}
