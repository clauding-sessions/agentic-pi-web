// [agentic-fork] builtin:workflow-tools (06 §5.3 pi.workflowTool): sub-workflows a workflow agent
// may call as tools. The specs live in the session's workflow-run entry, so a reopened session
// keeps its tools. A call starts an `integrated` execution and returns its output items as JSON.

import { Type } from "typebox";
import { defineTool, type InlineExtension } from "@earendil-works/pi-coding-agent";
import type { WorkflowToolSpec } from "./meta";

export const WORKFLOW_TOOLS_EXTENSION_NAME = "pi-web-workflow-tools";
const RESULT_MAX_BYTES = 64 * 1024;

export interface WorkflowToolRunner {
  (spec: WorkflowToolSpec, input: Record<string, unknown>, signal: AbortSignal | undefined): Promise<{ executionId: string; status: string; items: unknown[]; error?: string }>;
}

/** The service is reached lazily: a session may open before the workflow service exists. */
async function defaultRunner(spec: WorkflowToolSpec, input: Record<string, unknown>, signal: AbortSignal | undefined) {
  const { agentPersistence } = await import("./session");
  let service = agentPersistence();
  if (!service) {
    const { getWorkflowService } = await import("../service");
    getWorkflowService();
    service = agentPersistence();
  }
  if (!service) throw new Error("Workflows are not available");
  const workflow = service.store.get(spec.workflowId);
  if (!workflow) throw new Error(`Workflow "${spec.workflowId}" does not exist`);
  if (workflow.settings.callerPolicy === "none") throw new Error(`"${workflow.name}" may not be called by other workflows`);
  const trigger = workflow.nodes.find((node) => !node.disabled && node.type === "pi.executeWorkflowTrigger");
  if (!trigger) throw new Error(`"${workflow.name}" has no Execute Workflow Trigger`);
  const { mapSubWorkflowInput } = await import("../nodes/workflow-calls");
  const run = service.run({
    workflow: structuredClone(workflow),
    mode: "integrated",
    triggerNode: trigger.name,
    triggerItems: mapSubWorkflowInput(trigger, [{ json: input }]),
  });
  const host = service;
  const timer = setTimeout(() => host.stop(run.executionId), spec.timeoutMs);
  const onAbort = () => host.stop(run.executionId);
  signal?.addEventListener("abort", onAbort, { once: true });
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
    signal?.removeEventListener("abort", onAbort);
  }
}

export function workflowToolResultText(result: { executionId: string; status: string; items: unknown[]; error?: string }): string {
  if (result.status !== "success") return `The workflow failed (execution ${result.executionId}): ${result.error ?? result.status}`;
  const text = JSON.stringify(result.items.length === 1 ? result.items[0] : result.items, null, 2);
  if (Buffer.byteLength(text, "utf8") <= RESULT_MAX_BYTES) return text;
  return `${Buffer.from(text, "utf8").subarray(0, RESULT_MAX_BYTES).toString("utf8")}\n… (truncated to ${RESULT_MAX_BYTES / 1024} KB; execution ${result.executionId} holds the full output)`;
}

export function createWorkflowToolsExtension(specs: readonly WorkflowToolSpec[], runner: WorkflowToolRunner = defaultRunner): InlineExtension {
  return {
    name: WORKFLOW_TOOLS_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      for (const spec of specs) {
        const schema = spec.inputSchema && typeof spec.inputSchema === "object"
          ? spec.inputSchema
          : { type: "object", properties: {}, additionalProperties: true };
        pi.registerTool(defineTool({
          name: spec.name,
          label: spec.name,
          description: spec.description || `Runs the workflow ${spec.workflowId}`,
          parameters: Type.Unsafe<Record<string, unknown>>(schema),
          async execute(_toolCallId, params, signal) {
            try {
              const result = await runner(spec, (params ?? {}) as Record<string, unknown>, signal);
              return { content: [{ type: "text", text: workflowToolResultText(result) }], details: { executionId: result.executionId, status: result.status } };
            } catch (error) {
              return { content: [{ type: "text", text: `The workflow tool failed: ${error instanceof Error ? error.message : String(error)}` }], details: undefined };
            }
          },
        }));
      }
    },
  };
}
