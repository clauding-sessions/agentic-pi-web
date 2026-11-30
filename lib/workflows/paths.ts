// [agentic-fork] Where workflow state lives (01-data-model.md §1). Follows the SDK's
// getAgentDir(), so PI_CODING_AGENT_DIR moves it like the rest of pi.

import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { join } from "path";

export function workflowsDir(agentDir = getAgentDir()): string {
  return join(agentDir, "workflows");
}

export function workflowsTrashDir(agentDir = getAgentDir()): string {
  return join(workflowsDir(agentDir), ".trash");
}

export function workflowsDbPath(agentDir = getAgentDir()): string {
  return join(agentDir, "workflows.db");
}

export function workflowDataDir(agentDir = getAgentDir()): string {
  return join(agentDir, "workflow-data");
}

export function workflowsLockPath(agentDir = getAgentDir()): string {
  return join(agentDir, "workflows.lock");
}
