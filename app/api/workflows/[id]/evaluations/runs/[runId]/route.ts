// [agentic-fork] GET one evaluation run with its rows' results | DELETE it (P6).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; runId: string }> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const { id, runId } = await params;
    const run = getWorkflowService().evaluations.run(runId);
    if (!run || run.workflowId !== id) return apiError("not_found", "No such evaluation run", 404);
    return NextResponse.json({ run }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: Context) {
  try {
    const { id, runId } = await params;
    const service = getWorkflowService();
    const run = service.evaluations.run(runId);
    if (!run || run.workflowId !== id) return apiError("not_found", "No such evaluation run", 404);
    if (run.status === "running") return apiError("invalid_request", "Stop the run before deleting it", 409);
    service.evaluations.deleteRun(runId);
    return new Response(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
