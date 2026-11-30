// [agentic-fork] POST { useCurrentWorkflow? } retry a failed execution (08 §3): from the failed node
// with the earlier run data, else from the trigger with its payload; mode `retry`, `retryOf`.
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { retryState } from "@/lib/workflows/engine/continue";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    const service = getWorkflowService();
    const summary = service.executions.get(id);
    if (!summary) return apiError("not_found", "Execution not found");
    if (summary.status !== "error" && summary.status !== "crashed" && summary.status !== "canceled") {
      return apiError("not_retryable", "Only failed, crashed or canceled executions can be retried", 409);
    }
    const data = service.executions.getData(id);
    if (!data) return apiError("no_execution_data", "The execution kept no data to retry from (Workflow settings › Save failed executions)", 409);
    const current = body.useCurrentWorkflow === true ? service.store.get(summary.workflowId) : undefined;
    if (body.useCurrentWorkflow === true && !current) return apiError("not_found", "The workflow no longer exists");
    const workflow = structuredClone(current ?? data.workflow);
    const state = retryState(data.runData, summary.errorNode, workflow);
    const { executionId } = service.run({
      workflow,
      mode: "retry",
      retryOf: id,
      ...(summary.triggerNode ? { triggerNode: summary.triggerNode } : {}),
      ...(state ? { resume: state } : { ...(data.triggerPayload ? { triggerItems: data.triggerPayload } : {}) }),
      ...(summary.customData ? { customData: summary.customData } : {}),
    });
    service.executions.audit("execution_retried", { workflowId: summary.workflowId, executionId, data: { retryOf: id, fromNode: state?.stack[0]?.node ?? null } });
    return NextResponse.json({ executionId }, { status: 202, headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
