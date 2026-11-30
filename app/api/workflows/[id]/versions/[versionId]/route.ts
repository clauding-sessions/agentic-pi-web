// [agentic-fork] GET one saved version of a workflow (08-api.md §2).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; versionId: string }> }) {
  try {
    const { id, versionId } = await params;
    const workflow = getWorkflowService().store.version(id, versionId);
    if (!workflow) return apiError("not_found", "Version not found", 404);
    return NextResponse.json({ workflow }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
