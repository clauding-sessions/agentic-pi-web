// The workflow-run entry an agent node writes into its Pi session (06-pi-agent.md §5.1). The
// entry's type, the subagent policy and the sub-workflow tools are shared with the readers of
// the entry (@pi2web/shared/workflow-session).
import type { SubagentPolicy, WorkflowSessionTool } from "@pi2web/shared/workflow-session";

/**
 * The subagent resource snapshot (the server's subagent resource snapshot) plus the selection of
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
  /** Missing: a session with Pi2Web's own resources (no profile, no resource sub-nodes). */
  resourceSnapshot?: WorkflowResourceSnapshot;
  subagentPolicy?: SubagentPolicy;
  workflowTools?: WorkflowSessionTool[];
}
