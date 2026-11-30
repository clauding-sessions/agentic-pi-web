// [agentic-fork] GET ?workflowId=&status=&mode=&from=&to=&customKey=&customValue=&cursor=&limit= | DELETE { ids } (08-api.md §3).
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE, parseList, readJsonBody } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";
import type { ExecutionMode, ExecutionStatus } from "@/lib/workflows/types";

export const dynamic = "force-dynamic";

const STATUSES: readonly ExecutionStatus[] = ["new", "running", "waiting", "success", "error", "canceled", "crashed"];
const MODES: readonly ExecutionMode[] = ["manual", "trigger", "webhook", "retry", "integrated", "error", "builder_test", "evaluation"];

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const service = getWorkflowService();
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const page = service.executions.list({
      ...(url.searchParams.get("workflowId") ? { workflowId: url.searchParams.get("workflowId")! } : {}),
      ...(parseList(url.searchParams.get("status"), STATUSES) ? { status: parseList(url.searchParams.get("status"), STATUSES)! } : {}),
      ...(parseList(url.searchParams.get("mode"), MODES) ? { mode: parseList(url.searchParams.get("mode"), MODES)! } : {}),
      ...(url.searchParams.get("from") ? { from: url.searchParams.get("from")! } : {}),
      ...(url.searchParams.get("to") ? { to: url.searchParams.get("to")! } : {}),
      ...(url.searchParams.get("customKey") ? { customData: { key: url.searchParams.get("customKey")!, value: url.searchParams.get("customValue") ?? "" } } : {}),
      ...(url.searchParams.get("cursor") ? { cursor: url.searchParams.get("cursor")! } : {}),
      limit: Number.isFinite(limit) ? limit : 50,
    });
    return NextResponse.json({ ...page, running: service.manager.runningCount, queued: service.manager.queuedCount }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const body = await readJsonBody(request);
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
    const deleted = getWorkflowService().executions.delete(ids);
    return NextResponse.json({ deleted: deleted.length }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
