// [agentic-fork] POST { versionId } restore an earlier version as a new version with source
// `restore` (08 §2); `versionId` in the body is the current one (409 version_conflict otherwise).
import { apiError, errorResponse, readJsonBody, workflowResponse } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; versionId: string }> }) {
  try {
    const { id, versionId } = await params;
    const body = await readJsonBody(request);
    if (typeof body.versionId !== "string") return apiError("invalid_request", "versionId (the current version) is required");
    const service = getWorkflowService();
    const current = service.store.require(id);
    const earlier = service.store.version(id, versionId);
    if (!earlier) return apiError("not_found", "Version not found", 404);
    const workflow = service.store.save({ ...earlier, id, active: current.active }, body.versionId, "restore");
    service.executions.audit("workflow_saved", { workflowId: id, data: { versionId: workflow.versionId, source: "restore", from: versionId } });
    await service.triggers.onSaved(workflow);
    return workflowResponse(service, workflow, undefined, request);
  } catch (error) {
    return errorResponse(error);
  }
}
