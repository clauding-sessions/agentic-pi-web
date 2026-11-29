// [agentic-fork] POST { active, cancelRunning? } activate or deactivate a workflow (08-api.md §2,
// 07-triggers.md §1.2): all triggers or none; 422 activation_failed with details.issues.
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody, webhookBase } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    if (typeof body.active !== "boolean") return apiError("invalid_request", "active must be true or false");
    const service = getWorkflowService();
    await service.started;
    service.store.require(id);
    if (body.active) {
      await service.triggers.activate(id);
    } else {
      await service.triggers.deactivate(id);
      if (body.cancelRunning === true) {
        for (const executionId of service.manager.runningIds()) {
          if (service.executions.get(executionId)?.workflowId === id) service.manager.stop(executionId);
        }
      }
    }
    return NextResponse.json({ activation: service.triggers.activation(id, webhookBase(service, request)) }, { headers: NO_STORE });
  } catch (error) {
    const details = (error as { details?: unknown }).details;
    if ((error as { code?: string }).code === "activation_failed") {
      return apiError("activation_failed", error instanceof Error ? error.message : "Activation failed", 422, details);
    }
    return errorResponse(error);
  }
}
