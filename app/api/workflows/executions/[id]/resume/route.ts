// [agentic-fork] POST { data? } resume a waiting execution from the UI (08 §3), behind the password:
// a webhook wait gets `data` as its item, a time wait continues at once.
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    const service = getWorkflowService();
    const state = service.manager.waitingState(id);
    if (!state) return apiError("execution_not_waiting", "The execution is not waiting", 409);
    const data = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data as Record<string, unknown> : {};
    const started = service.manager.resume(id, state.request.webhook ? { items: [{ json: { headers: {}, params: {}, query: {}, body: data } }] } : {});
    if (!started) return apiError("execution_not_waiting", "The execution is not waiting", 409);
    service.executions.audit("execution_resumed", { executionId: id, data: { by: "ui" } });
    return NextResponse.json({ status: "running" }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
