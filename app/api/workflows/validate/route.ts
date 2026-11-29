// [agentic-fork] POST { workflow } structural and semantic issues (08-api.md §4), plus the ports of
// nodes whose type computes them from parameters (the editor draws those from here).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { dynamicNodePorts } from "@/lib/workflows/editor-helpers";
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
    const service = getWorkflowService();
    const workflow = body.workflow as WorkflowFile;
    return NextResponse.json({
      issues: service.validate(workflow, { forActivation: body.forActivation === true }),
      ports: dynamicNodePorts(workflow, service.registry),
    }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
