// A subagent's extension tools (T7.3/4): with `ext:` selectors in its
// profile, the child's pi loads its extensions with every tool admitted
// (@pi2web/shared/subagent `subagentLaunch`), and its bridge keeps active only
// the extension tools the selectors grant (extension-selectors.ts). pi's own
// tools, pi's built-in extensions (MCP, tool search, Code mode) and the
// bridge's own tools stay as the launch set them. The selectors come from the
// child's own metadata entry, so a reopened child keeps them. A workflow
// agent's `ext:` selectors work alike, from its first workflow-run entry
// (T9.3/3, @pi2web/shared/workflow-session `workflowRunLaunch`).
import { parseSubagentSnapshot, SUBAGENT_META_TYPE } from "@pi2web/shared/subagent";
import { parseWorkflowRun, WORKFLOW_RUN_META_TYPE } from "@pi2web/shared/workflow-session";
import { selectExtensionTools, type ExtensionLike } from "./extension-selectors.ts";
import type { ExtensionApi, ToolInfoView } from "./pi-api.ts";

interface EntryLike {
  type?: unknown;
  customType?: unknown;
  data?: unknown;
}

/** The selectors of this session's subagent or workflow-run entry; undefined for any other session. */
export function subagentSelectors(entries: readonly unknown[]): { granted: string[]; denied: string[] } | undefined {
  const meta = (entries as readonly EntryLike[]).find((e) => e?.type === "custom" && (e.customType === SUBAGENT_META_TYPE || e.customType === WORKFLOW_RUN_META_TYPE));
  const snapshot = meta?.customType === WORKFLOW_RUN_META_TYPE
    ? parseWorkflowRun(meta.data)?.snapshot
    : parseSubagentSnapshot((meta?.data as { resourceSnapshot?: unknown } | undefined)?.resourceSnapshot);
  return snapshot?.extensionTools ? { granted: snapshot.extensionTools, denied: snapshot.disallowedExtensionTools ?? [] } : undefined;
}

const fromExtension = (tool: ToolInfoView, ownPath: string) => tool.sourceInfo !== undefined && tool.sourceInfo.source !== "builtin" && tool.sourceInfo.path !== ownPath;

/** Narrows the active tools to what the selectors grant; does nothing in a session without them. */
export function applySubagentSelectors(pi: ExtensionApi, entries: readonly unknown[], ownPath: string): void {
  const selectors = subagentSelectors(entries);
  if (!selectors) return;
  const all = pi.getAllTools();
  const byPath = new Map<string, ExtensionLike>();
  for (const tool of all) {
    if (!fromExtension(tool, ownPath) || !tool.sourceInfo) continue;
    const extension = byPath.get(tool.sourceInfo.path) ?? { path: tool.sourceInfo.path, sourceInfo: tool.sourceInfo, tools: [] };
    byPath.set(tool.sourceInfo.path, { ...extension, tools: [...extension.tools, tool.name] });
  }
  const granted = new Set(selectExtensionTools([...byPath.values()], selectors.granted, selectors.denied));
  const extensionTools = new Set(all.filter((tool) => fromExtension(tool, ownPath)).map((tool) => tool.name));
  pi.setActiveTools(pi.getActiveTools().filter((name) => !extensionTools.has(name) || granted.has(name)));
}
