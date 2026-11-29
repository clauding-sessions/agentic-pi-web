// [agentic-fork] GET a workflow's versions (08-api.md §2).
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const limit = Number(new URL(request.url).searchParams.get("limit") ?? "50");
    const service = getWorkflowService();
    service.store.require(id);
    return NextResponse.json({ items: service.store.versions(id, Number.isFinite(limit) ? limit : 50) }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
