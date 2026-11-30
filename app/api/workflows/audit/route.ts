// [agentic-fork] GET ?action=&workflowId=&before=&limit= the audit log (12 §7), newest first.
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const before = Number(params.get("before"));
    const limit = Number(params.get("limit"));
    const items = getWorkflowService().executions.auditEntries({
      ...(params.get("action") ? { action: params.get("action")! } : {}),
      ...(params.get("workflowId") ? { workflowId: params.get("workflowId")! } : {}),
      ...(Number.isFinite(before) && before > 0 ? { before } : {}),
      ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
    });
    return NextResponse.json({ items }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
