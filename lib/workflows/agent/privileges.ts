// [agentic-fork] Whether an agent node may write files, run commands or reach MCP servers
// (12 §2.5, §5.2): from its Tools sub-node, else its profile, else its tool preset.

import type { WorkflowFile, WorkflowNode } from "../types";

const WRITING = new Set(["bash", "edit", "write", "powershell"]);

export interface PrivilegeProfile {
  tools: string[];
  loadExtensions: boolean;
  mcp?: "on" | "off";
}

function connectedSubNode(workflow: WorkflowFile, agent: WorkflowNode, type: string, port: string): WorkflowNode | undefined {
  return workflow.nodes.find((candidate) => candidate.type === type && !candidate.disabled
    && ((workflow.connections[candidate.name] as Record<string, ({ node: string }[] | null)[]> | undefined)?.[port] ?? []).some((targets) => targets?.some((target) => target.node === agent.name)));
}

export function agentMayWrite(workflow: WorkflowFile, node: WorkflowNode, profile: (name: string, cwd: string) => PrivilegeProfile | undefined): boolean {
  if (node.type !== "pi.agent" || node.disabled) return false;
  if (connectedSubNode(workflow, node, "pi.mcp", "ai_mcp")) return true;
  const toolsNode = connectedSubNode(workflow, node, "pi.tools", "ai_tools");
  if (toolsNode) {
    const preset = String(toolsNode.parameters.preset ?? "coding");
    if (preset === "readOnly" || preset === "chatOnly") return toolsNode.parameters.extensions !== "none" && preset !== "chatOnly";
    if (preset === "custom") {
      const list = String(toolsNode.parameters.tools ?? "").split(/[\s,]+/).map((name) => name.trim().toLowerCase());
      return list.some((name) => WRITING.has(name)) || toolsNode.parameters.extensions !== "none";
    }
    return true;
  }
  const profileName = typeof node.parameters.agentProfile === "string" ? node.parameters.agentProfile.trim() : "";
  if (profileName) {
    const cwd = typeof node.parameters.cwd === "string" ? node.parameters.cwd : "";
    const resolved = profile(profileName, cwd);
    if (!resolved) return true;
    return resolved.tools.some((name) => WRITING.has(name)) || resolved.loadExtensions || resolved.mcp === "on";
  }
  const tools = node.parameters.tools ?? "configured";
  if (tools === "read-only" || tools === "none") return false;
  if (tools === "custom") {
    const list = String(node.parameters.toolList ?? "").split(/[\s,]+/).map((name) => name.trim().toLowerCase());
    return list.some((name) => WRITING.has(name));
  }
  return true;
}
