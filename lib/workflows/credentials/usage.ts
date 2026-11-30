// [agentic-fork] Which workflows use a credential (08-api.md §5 `usedBy`, `credential_in_use`).

import type { WorkflowStore } from "../store";

export function credentialUsage(store: WorkflowStore): Map<string, { workflowId: string; name: string }[]> {
  const usage = new Map<string, { workflowId: string; name: string }[]>();
  for (const row of store.list()) {
    let workflow;
    try {
      workflow = store.get(row.id);
    } catch {
      continue;
    }
    if (!workflow) continue;
    const ids = new Set(workflow.nodes.flatMap((node) => Object.values(node.credentials ?? {}).map((reference) => reference.id)));
    for (const id of ids) {
      const list = usage.get(id) ?? [];
      list.push({ workflowId: workflow.id, name: workflow.name });
      usage.set(id, list);
    }
  }
  return usage;
}
