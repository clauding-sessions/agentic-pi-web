// [agentic-fork] GET the workflow's evaluation runs (newest first) | POST start one over its saved
// version and dataset → 202 { runId } (P6, plan §2.1 Evaluations).
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    service.store.require(id);
    return NextResponse.json({ runs: service.evaluations.runs(id) }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(_request: Request, { params }: Context) {
  try {
    const { id } = await params;
    return NextResponse.json({ runId: getWorkflowService().evaluate(id) }, { status: 202, headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
