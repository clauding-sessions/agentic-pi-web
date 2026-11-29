// [agentic-fork] POST stop a running or queued execution (08-api.md §3).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    const execution = service.executions.get(id);
    if (!execution) return apiError("not_found", "Execution not found", 404);
    if (!service.manager.stop(id)) return apiError("execution_not_running", "The execution is not running", 409);
    service.executions.audit("execution_stopped", { workflowId: execution.workflowId, executionId: id });
    return NextResponse.json({ status: service.executions.get(id)?.status ?? execution.status }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
