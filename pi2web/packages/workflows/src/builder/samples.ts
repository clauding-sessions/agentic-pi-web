// Small helpers of the builder's answers: node sizes for laying out a proposal, example items of a
// trigger for a test run (10 §2 "simulated triggers"), and items shortened for a tool result.

import type { Item, WorkflowNode } from "../types.ts";

const SUB_NODE_TYPES: ReadonlySet<string> = new Set(["pi.model", "pi.subagent", "pi.skills", "pi.mcp", "pi.tools", "pi.workflowTool", "pi.memory", "pi.outputParser"]);

export function nodeBox(node: WorkflowNode): { width: number; height: number } {
  if (node.type === "pi.agent") return { width: 400, height: 100 };
  if (SUB_NODE_TYPES.has(node.type)) return { width: 80, height: 80 };
  return { width: 100, height: 100 };
}

export function compactItems(items: Item[] | null | undefined): unknown {
  return (items ?? []).slice(0, 3).map((item) => {
    const text = JSON.stringify(item.json);
    return text.length > 1000 ? `${text.slice(0, 1000)}…` : item.json;
  });
}

/** Example items of a trigger type; the home folder is never named (the session trigger's cwd is a placeholder). */
export function sampleTriggerItem(trigger: WorkflowNode): Record<string, unknown> {
  const now = new Date().toISOString();
  switch (trigger.type) {
    case "pi.webhook":
      return { headers: { "content-type": "application/json" }, params: {}, query: {}, body: { example: true } };
    case "pi.scheduleTrigger":
      return { timestamp: now, "Readable date": now };
    case "pi.errorTrigger":
      return { execution: { id: "example", error: { message: "Example error" }, lastNodeExecuted: "Example", mode: "trigger" }, workflow: { id: "example", name: "Example" } };
    case "pi.fileTrigger":
      return { event: "change", path: "/example/file.txt" };
    case "pi.gitTrigger":
      return { event: "commit", branch: "main", sha: "0000000" };
    case "pi.sessionTrigger":
      return { event: "run_finished", sessionId: "example", cwd: "/example/project" };
    default:
      return {};
  }
}
