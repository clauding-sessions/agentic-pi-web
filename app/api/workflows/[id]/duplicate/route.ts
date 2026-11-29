// [agentic-fork] POST { name? } copy a workflow, inactive (08-api.md §2).
import { errorResponse, readJsonBody, workflowResponse } from "@/lib/workflows/api";
import { newId } from "@/lib/workflows/ids";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    const service = getWorkflowService();
    const source = service.store.require(id);
    const copy = service.store.create({
      ...source,
      name: typeof body.name === "string" && body.name.trim() ? body.name : `${source.name} (copy)`,
      // Webhook ids must stay unique across workflows.
      nodes: source.nodes.map((node) => (node.webhookId ? { ...node, webhookId: newId() } : node)),
      staticData: {},
    });
    return workflowResponse(service, copy, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
