// [agentic-fork] Server helpers for the editor: per-node ports of dynamic node types (returned by
// POST /api/workflows/validate) and the dynamic options of POST /api/workflows/node-options.

import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { getProjectTrustStatus } from "../project-trust";
import { nodePorts, resolveOutputNames, type NodeTypeRegistry } from "./registry";
import type { OptionValue, PortSpec } from "./node-types";
import type { WorkflowFile } from "./types";

export interface NodePorts {
  inputs: PortSpec[];
  outputs: PortSpec[];
  outputNames: string[];
}

/** Ports only for nodes whose type computes them from parameters; the catalog covers the rest. */
export function dynamicNodePorts(workflow: Pick<WorkflowFile, "nodes">, registry: NodeTypeRegistry): Record<string, NodePorts> {
  const result: Record<string, NodePorts> = {};
  for (const node of workflow.nodes ?? []) {
    const registered = registry.get(node.type);
    if (!registered) continue;
    const { definition } = registered;
    if (typeof definition.inputs !== "function" && typeof definition.outputs !== "function" && typeof definition.outputNames !== "function") continue;
    const ports = nodePorts(definition, { parameters: node.parameters ?? {}, ...(node.onError ? { onError: node.onError } : {}) });
    result[node.name] = { ...ports, outputNames: resolveOutputNames(definition, node.parameters ?? {}) };
  }
  return result;
}

/** Folders Pi Web may work in, newest session first: the projects a Pi Agent node can use. */
export async function projectOptions(): Promise<OptionValue[]> {
  const { listAllSessions } = await import("../session-reader");
  const sessions = await listAllSessions({ allowStale: true });
  const latest = new Map<string, number>();
  for (const session of sessions) {
    const time = Date.parse(session.modified) || 0;
    for (const folder of [session.cwd, session.projectRoot]) {
      if (!folder) continue;
      latest.set(folder, Math.max(latest.get(folder) ?? 0, time));
    }
  }
  return [...latest.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([folder]) => ({ name: folder.split(/[\\/]/).filter(Boolean).pop() ?? folder, value: folder, description: folder }));
}

/** Server names in mcp.json (global, and the project's when it is trusted): the MCP sub-node's picker. */
export function readMcpServerNames(cwd: string | undefined): string[] {
  const agentDir = getAgentDir();
  const files = [join(agentDir, "mcp.json")];
  if (cwd && getProjectTrustStatus(cwd, agentDir).trusted) files.push(join(cwd, ".pi", "mcp.json"));
  const names = new Set<string>();
  for (const file of files) {
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: Record<string, unknown> };
      for (const name of Object.keys(parsed.mcpServers ?? {})) names.add(name);
    } catch {
      // Settings › MCP reports an unreadable file.
    }
  }
  return [...names].sort();
}
