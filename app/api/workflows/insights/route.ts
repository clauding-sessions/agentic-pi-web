// [agentic-fork] GET ?from=&to=&workflowId=&tests=1 insights over a time range (08 §6; default the
// last 7 days): totals and the range before, per day, per workflow, per model, top errors, builder.
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE } from "@/lib/workflows/api";
import { computeInsights } from "@/lib/workflows/insights";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const to = params.get("to") ?? new Date().toISOString();
    const from = params.get("from") ?? new Date(Date.parse(to) - 7 * 86_400_000).toISOString();
    const workflowId = params.get("workflowId") ?? undefined;
    try {
      return NextResponse.json(computeInsights(getWorkflowService().db, { from, to, ...(workflowId ? { workflowId } : {}), includeTests: params.get("tests") === "1" }), { headers: NO_STORE });
    } catch (error) {
      if ((error as { code?: string }).code === "invalid_request") return apiError("invalid_request", (error as Error).message);
      throw error;
    }
  } catch (error) {
    return errorResponse(error);
  }
}
