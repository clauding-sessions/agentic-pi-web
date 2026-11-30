// [agentic-fork] GET the workflow's builder session id | POST { message, provider?, modelId?,
// thinkingLevel? } open or create the builder session and send the message (08-api.md §7).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    service.store.require(id);
    const { builderSessionId } = await import("@/lib/workflows/builder/host");
    const sessionId = builderSessionId(service, id);
    return NextResponse.json(sessionId ? { sessionId } : {}, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request, 1024 * 1024);
    if (typeof body.message !== "string" || !body.message.trim()) return apiError("invalid_request", "message is required");
    const service = getWorkflowService();
    service.store.require(id);
    const { sendBuilderMessage } = await import("@/lib/workflows/builder/host");
    const result = await sendBuilderMessage(id, {
      message: body.message,
      ...(typeof body.provider === "string" && typeof body.modelId === "string" ? { provider: body.provider, modelId: body.modelId } : {}),
      ...(typeof body.thinkingLevel === "string" ? { thinkingLevel: body.thinkingLevel } : {}),
    });
    return NextResponse.json(result, { status: result.created ? 201 : 200, headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
