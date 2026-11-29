// [agentic-fork] POST { nodeName, workflow? } listen for a test event for 120 s | GET the listener |
// DELETE stop listening (08-api.md §2, 07-triggers.md §4). The unsaved editor state is what runs.
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody, webhookBase } from "@/lib/workflows/api";
import { checkWorkflowStructure } from "@/lib/workflows/schema";
import { getWorkflowService } from "@/lib/workflows/service";
import type { WorkflowFile } from "@/lib/workflows/types";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    if (typeof body.nodeName !== "string" || !body.nodeName) return apiError("invalid_request", "nodeName is required");
    const service = getWorkflowService();
    const saved = service.store.require(id);
    let workflow: WorkflowFile = saved;
    if (body.workflow && typeof body.workflow === "object") {
      const candidate = { ...(body.workflow as WorkflowFile), id: saved.id, schemaVersion: 1 as const, active: saved.active };
      const structural = checkWorkflowStructure(candidate);
      if (structural.length) return apiError("validation_failed", structural[0].message, 422, { issues: structural });
      workflow = candidate;
    }
    // The editor's nodes may lack a webhook id until saved: give them the saved one or their own id.
    const savedIds = new Map(saved.nodes.map((node) => [node.id, node.webhookId]));
    workflow = { ...workflow, nodes: workflow.nodes.map((node) => (node.webhookId ? node : { ...node, webhookId: savedIds.get(node.id) ?? node.id })) };
    const { path, expiresAt } = service.triggers.registerTestWebhook(workflow, body.nodeName);
    return NextResponse.json({ testUrl: `${webhookBase(service, request)}/webhook-test/${path}`, expiresAt }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function GET(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    const listener = service.triggers.testWebhookOf(id);
    return NextResponse.json(listener ? { testUrl: `${webhookBase(service, request)}/webhook-test/${listener.path}`, expiresAt: listener.expiresAt } : {}, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: Context) {
  try {
    const { id } = await params;
    getWorkflowService().triggers.unregisterTestWebhooks(id);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
