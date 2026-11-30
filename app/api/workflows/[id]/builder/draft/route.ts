// [agentic-fork] PUT { workflow } the editor's unsaved state, which the builder's workflow_get reads
// (08-api.md §7, 10 §4).
import { apiError, errorResponse, readJsonBody } from "@/lib/workflows/api";
import { isWorkflowFile } from "@/lib/workflows/schema";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    getWorkflowService().store.require(id);
    if (!isWorkflowFile({ ...(body.workflow as object), id, schemaVersion: 1 })) return apiError("validation_failed", "workflow is not a valid workflow");
    const { setDraft } = await import("@/lib/workflows/builder/host");
    setDraft(id, body.workflow as never);
    return new Response(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
