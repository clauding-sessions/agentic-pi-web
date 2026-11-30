// [agentic-fork] POST { workflow?, triggerNode?, destinationNode?, pinData?, startItems? }
// run manually: the given editor state or the saved workflow (08-api.md §2). With destinationNode and
// previousExecutionId, clean ancestors keep that execution's run data (02 §12).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { partialRunState } from "@/lib/workflows/engine/continue";
import { checkWorkflowStructure } from "@/lib/workflows/schema";
import { getWorkflowService } from "@/lib/workflows/service";
import type { Item, WorkflowFile } from "@/lib/workflows/types";

export const dynamic = "force-dynamic";

function items(value: unknown): Item[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((entry) => (entry && typeof entry === "object" && "json" in entry ? entry as Item : { json: (entry ?? {}) as Record<string, unknown> }));
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request);
    const service = getWorkflowService();
    const saved = service.store.require(id);
    let workflow: WorkflowFile = saved;
    if (body.workflow && typeof body.workflow === "object") {
      const candidate = { ...(body.workflow as WorkflowFile), id: saved.id, schemaVersion: 1 as const, active: saved.active };
      const structural = checkWorkflowStructure(candidate);
      if (structural.length) return apiError("validation_failed", structural[0].message, 422, { issues: structural });
      workflow = candidate;
    }
    const triggerNode = typeof body.triggerNode === "string" ? body.triggerNode : undefined;
    const destinationNode = typeof body.destinationNode === "string" ? body.destinationNode : undefined;
    const pinData = body.pinData && typeof body.pinData === "object" ? body.pinData as Record<string, Item[]> : workflow.pinData;
    const startItems = items(body.startItems);
    const previousId = typeof body.previousExecutionId === "string" ? body.previousExecutionId : undefined;
    const previous = previousId && destinationNode ? service.executions.getData(previousId) : undefined;
    const partial = destinationNode && previous && service.executions.get(previousId!)?.workflowId === id
      ? partialRunState({ ...workflow, pinData }, destinationNode, previous)
      : null;
    const { executionId } = service.run({
      workflow: structuredClone(workflow),
      mode: "manual",
      ...(triggerNode ? { triggerNode } : {}),
      ...(destinationNode ? { destinationNode } : {}),
      ...(startItems ? { triggerItems: startItems } : {}),
      ...(partial ? { resume: partial } : {}),
      pinData,
    });
    service.executions.audit("manual_run", { workflowId: id, executionId });
    return NextResponse.json({ executionId }, { status: 202, headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
