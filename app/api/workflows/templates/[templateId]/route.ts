// [agentic-fork] POST use a template (P6): a new inactive workflow with meta.templateId (and the
// template's evaluation dataset) → 201 { workflow }.
import { apiError, errorResponse, readJsonBody, workflowResponse } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";
import { templateById } from "@/lib/workflows/templates";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ templateId: string }> }) {
  try {
    const { templateId } = await params;
    const template = templateById(templateId);
    if (!template) return apiError("not_found", "No such template", 404);
    const body = await readJsonBody(request).catch(() => ({} as Record<string, unknown>));
    const service = getWorkflowService();
    const workflow = service.store.create({
      // The client sends the name in the user's language.
      name: typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 128) : template.name,
      nodes: structuredClone(template.nodes),
      connections: structuredClone(template.connections),
      meta: { templateId: template.id },
    } as never, "import");
    if (template.dataset?.length) service.evaluations.saveDataset(workflow.id, template.dataset);
    service.executions.audit("template_used", { workflowId: workflow.id, data: { templateId: template.id } });
    return workflowResponse(service, workflow, { status: 201 }, request);
  } catch (error) {
    return errorResponse(error);
  }
}
