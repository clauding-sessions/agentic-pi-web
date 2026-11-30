// [agentic-fork] POST { action: accept|reject, versionId, nodeNames? } (08-api.md §7): accept saves
// with source `builder` (409 version_conflict when the workflow changed meanwhile).
import { apiError, errorResponse, readJsonBody, workflowResponse } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; proposalId: string }> }) {
  try {
    const { id, proposalId } = await params;
    const body = await readJsonBody(request);
    const service = getWorkflowService();
    const host = await import("@/lib/workflows/builder/host");
    if (body.action === "reject") {
      host.rejectProposal(id, proposalId);
      return new Response(null, { status: 204 });
    }
    if (body.action !== "accept") return apiError("invalid_request", "action must be accept or reject");
    if (typeof body.versionId !== "string") return apiError("invalid_request", "versionId is required");
    const nodeNames = Array.isArray(body.nodeNames) ? body.nodeNames.filter((name): name is string => typeof name === "string") : undefined;
    const workflow = await host.acceptProposal(id, proposalId, body.versionId, nodeNames);
    service.executions.audit("builder_accepted", { workflowId: id, data: { proposalId, versionId: workflow.versionId, ...(nodeNames ? { nodes: nodeNames.length } : {}) } });
    await service.triggers.onSaved(workflow);
    return workflowResponse(service, workflow);
  } catch (error) {
    return errorResponse(error);
  }
}
