// [agentic-fork] The workflow editor's own state outside the workflow (09-ui.md §3): its tabs, the
// banner over the canvas, the context menu, and the addresses and file name it uses.
import { errorMessage } from "@/lib/errors";
import type { WorkflowFile } from "@/lib/workflows/types";

export type EditorTab = "editor" | "executions" | "evaluations";

/** The line over the canvas. A conflict or an external change offers Reload and Keep mine. */
export interface EditorBanner {
  kind: "error" | "info" | "conflict" | "external";
  text: string;
  /** The version saved elsewhere, which Keep mine builds on. */
  versionId?: string;
}

export type ShowBanner = (banner: EditorBanner | null) => void;

export function errorBanner(reason: unknown): EditorBanner {
  return { kind: "error", text: errorMessage(reason) };
}

export type EditorMenu =
  | { kind: "node"; name: string; x: number; y: number }
  | { kind: "pane"; x: number; y: number; flow: [number, number] };

/** The editor's address for a tab, or for one execution of the Executions tab. */
export function editorPath(workflowId: string, tab: EditorTab = "editor", executionId?: string): string {
  const base = `/workflows/${encodeURIComponent(workflowId)}`;
  if (tab === "editor") return base;
  return executionId ? `${base}/${tab}/${encodeURIComponent(executionId)}` : `${base}/${tab}`;
}

/** A context menu stays inside the window: 240 px wide, 36 px a row. */
export function contextMenuPosition(at: { x: number; y: number }, rows: number, viewport: { width: number; height: number }): { left: number; top: number } {
  return { left: Math.min(at.x, viewport.width - 240), top: Math.min(at.y, viewport.height - rows * 36 - 16) };
}

export function workflowFileName(name: string): string {
  return `${(name || "workflow").replace(/[^\w.-]+/g, "_")}.json`;
}

/** Saves the workflow as it stands in the editor as a JSON file. */
export function downloadWorkflow(workflow: WorkflowFile): void {
  const blob = new Blob([`${JSON.stringify(workflow, null, 2)}\n`], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = workflowFileName(workflow.name);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
