// [agentic-fork] GET | PUT (versionId check) | PATCH name/tags/settings | DELETE a workflow (08-api.md §2).
import { NextResponse } from "next/server";
import { apiError, errorResponse, readJsonBody, workflowResponse } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";
import type { WorkflowFile, WorkflowSettings } from "@/lib/workflows/types";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    return workflowResponse(service, service.store.require(id), undefined, request);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    if (typeof body.versionId !== "string") return apiError("invalid_request", "versionId is required");
    if (!body.workflow || typeof body.workflow !== "object") return apiError("invalid_request", "workflow is required");
    const source = body.source === "autosave" || body.source === "builder" || body.source === "restore" ? body.source : "editor";
    const service = getWorkflowService();
    const workflow = service.store.save({ ...(body.workflow as WorkflowFile), id }, body.versionId, source);
    // [agentic-fork] 12 §7: saves are audited by version id only; autosaves would flood the log.
    if (source !== "autosave") service.executions.audit("workflow_saved", { workflowId: id, data: { versionId: workflow.versionId, source } });
    // Saving an active workflow re-activates it; on failure the old version keeps running (07 §1.2).
    await service.triggers.onSaved(workflow);
    return workflowResponse(service, workflow, undefined, request);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    if (typeof body.versionId !== "string") return apiError("invalid_request", "versionId is required");
    const service = getWorkflowService();
    const workflow = service.store.patch(id, {
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(Array.isArray(body.tags) ? { tags: body.tags.filter((tag): tag is string => typeof tag === "string") } : {}),
      ...(body.settings && typeof body.settings === "object" ? { settings: body.settings as WorkflowSettings } : {}),
    }, body.versionId);
    service.executions.audit("workflow_saved", { workflowId: id, data: { versionId: workflow.versionId, source: "patch" } });
    await service.triggers.onSaved(workflow);
    return workflowResponse(service, workflow, undefined, request);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    service.store.require(id);
    await service.triggers.onDeleted(id);
    service.store.delete(id);
    if (new URL(request.url).searchParams.get("keepExecutions") !== "1") service.executions.deleteForWorkflow(id);
    service.executions.audit("workflow_deleted", { workflowId: id });
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
