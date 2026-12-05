// Execute Workflow (05): a child execution in `integrated` mode that runs in its caller's
// slot, nested at most MAX_SUBWORKFLOW_DEPTH deep.
import { WorkflowError } from "../errors.ts";
import type { SubWorkflowRequest, SubWorkflowResult } from "../node-types.ts";
import { checkWorkflowStructure } from "../schema.ts";
import type { ExecutionSummary, WorkflowFile } from "../types.ts";
import type { ExecutionManagerDependencies, StartExecutionInput } from "./execution-types.ts";
import type { RunResult } from "./run-types.ts";

const MAX_SUBWORKFLOW_DEPTH = 10;

/** What a sub-workflow call needs from the manager. */
export interface SubWorkflowHost {
  deps: Pick<ExecutionManagerDependencies, "loadWorkflow" | "subWorkflowInput">;
  start(input: StartExecutionInput): { executionId: string; done: Promise<ExecutionSummary>; result: Promise<RunResult | undefined> };
  stop(executionId: string): boolean;
}

/** The workflow a request names: a saved one by id, or inline JSON. */
function requestedWorkflow(host: SubWorkflowHost, request: SubWorkflowRequest, parentExecutionId: string): WorkflowFile {
  if (request.workflowId) {
    const workflow = host.deps.loadWorkflow?.(request.workflowId);
    if (!workflow) throw new WorkflowError("workflow_not_found", `Workflow "${request.workflowId}" does not exist`);
    return workflow;
  }
  if (request.workflow && typeof request.workflow === "object") {
    const inline = request.workflow as WorkflowFile;
    const candidate = { ...inline, schemaVersion: 1 as const, id: inline.id || `inline-${parentExecutionId}` };
    const [problem] = checkWorkflowStructure(candidate);
    if (problem) throw new WorkflowError("invalid_parameter", `Workflow JSON: ${problem.message}`);
    return candidate;
  }
  throw new WorkflowError("invalid_parameter", "No workflow to execute");
}

/** Starts the child; waits for its result when the request asks to, and stops it with the caller. */
export async function executeSubWorkflow(
  host: SubWorkflowHost,
  parent: { executionId: string; input: StartExecutionInput },
  request: SubWorkflowRequest,
  signal: AbortSignal,
): Promise<SubWorkflowResult> {
  const depth = (parent.input.depth ?? 0) + 1;
  if (depth > MAX_SUBWORKFLOW_DEPTH) throw new WorkflowError("subworkflow_depth_exceeded", `Sub-workflows may nest ${MAX_SUBWORKFLOW_DEPTH} levels deep`);
  const workflow = requestedWorkflow(host, request, parent.executionId);
  if (workflow.settings.callerPolicy === "none") throw new WorkflowError("caller_not_allowed", `"${workflow.name}" may not be called by other workflows`);
  const trigger = workflow.nodes.find((node) => !node.disabled && node.type === "pi.executeWorkflowTrigger");
  if (!trigger) throw new WorkflowError("no_trigger", `"${workflow.name}" has no Execute Workflow Trigger`);
  const items = host.deps.subWorkflowInput ? host.deps.subWorkflowInput(trigger, request.items) : request.items;
  const child = host.start({
    workflow: structuredClone(workflow),
    mode: "integrated",
    triggerNode: trigger.name,
    triggerItems: items,
    parentExecutionId: parent.executionId,
    depth,
    ...(parent.input.dryRun ? { dryRun: true } : {}),
  });
  if (!request.waitForCompletion) return { executionId: child.executionId };
  const onAbort = () => host.stop(child.executionId);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const [summary, result] = await Promise.all([child.done, child.result]);
    return {
      executionId: child.executionId,
      status: summary.status,
      ...(result?.lastNodeOutput ? { items: result.lastNodeOutput } : {}),
      ...(result?.error ? { error: result.error } : {}),
    };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
