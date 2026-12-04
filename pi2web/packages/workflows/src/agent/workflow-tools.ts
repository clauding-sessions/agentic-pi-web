// A Pi Agent node's sub-workflow tools (06 §5.3 pi.workflowTool): a call starts an `integrated`
// execution of the named workflow and returns its output items. The server's bridge handler
// calls this with the spec it read from the session's own file (Pi Web's builtin:workflow-tools).

import { WorkflowError } from "../errors.ts";
import { mapSubWorkflowInput } from "../nodes/workflow-calls.ts";
import type { WorkflowService } from "../service.ts";

const RESULT_MAX_BYTES = 64 * 1024;

export interface WorkflowToolCall {
  workflowId: string;
  timeoutMs: number;
}

export interface WorkflowToolResult {
  executionId: string;
  status: string;
  items: unknown[];
  error?: string;
}

export async function runWorkflowTool(service: WorkflowService, spec: WorkflowToolCall, input: Record<string, unknown>, signal?: AbortSignal): Promise<WorkflowToolResult> {
  const workflow = service.store.get(spec.workflowId);
  if (!workflow) throw new WorkflowError("not_found", `Workflow "${spec.workflowId}" does not exist`);
  if (workflow.settings.callerPolicy === "none") throw new WorkflowError("caller_not_allowed", `"${workflow.name}" may not be called by other workflows`);
  const trigger = workflow.nodes.find((node) => !node.disabled && node.type === "pi.executeWorkflowTrigger");
  if (!trigger) throw new WorkflowError("no_trigger", `"${workflow.name}" has no Execute Workflow Trigger`);
  if (signal?.aborted) throw new WorkflowError("canceled", "The call was stopped");
  const run = service.run({
    workflow: structuredClone(workflow),
    mode: "integrated",
    triggerNode: trigger.name,
    triggerItems: mapSubWorkflowInput(trigger, [{ json: input as never }]),
  });
  const stop = () => void service.manager.stop(run.executionId);
  const timer = setTimeout(stop, spec.timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const [summary, result] = await Promise.all([run.done, run.result]);
    return {
      executionId: run.executionId,
      status: summary.status,
      items: (result?.lastNodeOutput ?? []).map((item) => item.json),
      ...(summary.errorMessage ? { error: summary.errorMessage } : {}),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export function workflowToolResultText(result: WorkflowToolResult): string {
  if (result.status !== "success") return `The workflow failed (execution ${result.executionId}): ${result.error ?? result.status}`;
  const text = JSON.stringify(result.items.length === 1 ? result.items[0] : result.items, null, 2) ?? "null";
  if (Buffer.byteLength(text, "utf8") <= RESULT_MAX_BYTES) return text;
  return `${Buffer.from(text, "utf8").subarray(0, RESULT_MAX_BYTES).toString("utf8")}\n… (truncated to ${RESULT_MAX_BYTES / 1024} KB; execution ${result.executionId} holds the full output)`;
}
