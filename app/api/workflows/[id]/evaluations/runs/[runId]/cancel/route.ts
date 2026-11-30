// [agentic-fork] POST stop a running evaluation after its current row (that row's execution is stopped).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string; runId: string }> }) {
  try {
    const { id, runId } = await params;
    const service = getWorkflowService();
    const run = service.evaluations.run(runId);
    if (!run || run.workflowId !== id) return apiError("not_found", "No such evaluation run", 404);
    return NextResponse.json({ canceled: service.cancelEvaluation(runId) }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
