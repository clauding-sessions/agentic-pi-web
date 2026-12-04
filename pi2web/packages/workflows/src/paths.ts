// Where workflow state lives inside the folder the server names (WorkflowServiceOptions.agentDir).

import { join } from "node:path";

export function workflowsDir(agentDir: string): string {
  return join(agentDir, "workflows");
}

export function workflowsTrashDir(agentDir: string): string {
  return join(workflowsDir(agentDir), ".trash");
}

export function workflowsDbPath(agentDir: string): string {
  return join(agentDir, "workflows.db");
}

export function workflowDataDir(agentDir: string): string {
  return join(agentDir, "workflow-data");
}

export function workflowsLockPath(agentDir: string): string {
  return join(agentDir, "workflows.lock");
}
