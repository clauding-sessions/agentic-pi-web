// [agentic-fork] POST { workflow } import a Pi Web or n8n workflow (plan §2.1, D5): a new, inactive
// workflow with source `import`; the reply lists what needs attention.
import { apiError, errorResponse, readJsonBody, workflowResponse } from "@/lib/workflows/api";
import { importWorkflow } from "@/lib/workflows/import/n8n";
import { getWorkflowService } from "@/lib/workflows/service";
import { newId } from "@/lib/workflows/ids";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    let result;
    try {
      result = importWorkflow(body.workflow);
    } catch (error) {
      return apiError("invalid_request", error instanceof Error ? error.message : String(error));
    }
    const service = getWorkflowService();
    const nodes = Array.isArray(result.workflow.nodes) ? result.workflow.nodes as Record<string, unknown>[] : [];
    // Webhook ids must be unique across workflows: an import gets fresh ones.
    const created = service.store.create({
      ...result.workflow,
      nodes: nodes.map((node) => (typeof node.webhookId === "string" ? { ...node, webhookId: newId() } : node)),
    } as never, "import");
    service.executions.audit("workflow_imported", { workflowId: created.id, data: { native: result.native, warnings: result.warnings.length } });
    const response = workflowResponse(service, created, { status: 201 });
    const json = await response.json() as Record<string, unknown>;
    return Response.json({ ...json, warnings: result.warnings }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
