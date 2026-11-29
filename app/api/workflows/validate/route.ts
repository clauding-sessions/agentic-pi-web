// [agentic-fork] POST { workflow } structural and semantic issues (08-api.md §4).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { checkWorkflowStructure } from "@/lib/workflows/schema";
import { getWorkflowService } from "@/lib/workflows/service";
import type { WorkflowFile } from "@/lib/workflows/types";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    if (!body.workflow || typeof body.workflow !== "object") return apiError("invalid_request", "workflow is required");
    const structural = checkWorkflowStructure(body.workflow);
    if (structural.length) return NextResponse.json({ issues: structural }, { headers: NO_STORE });
    return NextResponse.json({ issues: getWorkflowService().validate(body.workflow as WorkflowFile, { forActivation: body.forActivation === true }) }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
