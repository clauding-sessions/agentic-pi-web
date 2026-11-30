// [agentic-fork] GET ?includeData=1 one execution with run data and agent runs | DELETE (08-api.md §3).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE } from "@/lib/workflows/api";
import { publicNodeError } from "@/lib/workflows/errors";
import { getWorkflowService } from "@/lib/workflows/service";
import type { RunData } from "@/lib/workflows/types";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** Stacks stay in the log, not in the UI's default payload (01 §4.1). */
function withoutStacks(runData: RunData): RunData {
  return Object.fromEntries(Object.entries(runData).map(([name, runs]) => [
    name,
    runs.map((run) => (run.error ? { ...run, error: publicNodeError(run.error) } : run)),
  ]));
}

export async function GET(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    const execution = service.executions.get(id);
    if (!execution) return apiError("not_found", "Execution not found", 404);
    const includeData = new URL(request.url).searchParams.get("includeData") === "1";
    const data = includeData ? service.executions.getData(id) : undefined;
    return NextResponse.json({
      execution,
      ...(data ? { workflow: data.workflow, runData: withoutStacks(data.runData) } : {}),
      agentRuns: service.executions.agentRuns(id),
    }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    if (!service.executions.get(id)) return apiError("not_found", "Execution not found", 404);
    if (service.executions.delete([id]).length === 0) return apiError("execution_not_running", "A running execution cannot be deleted", 409);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
