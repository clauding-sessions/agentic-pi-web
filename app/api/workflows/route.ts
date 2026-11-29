// [agentic-fork] GET list workflows (?q=&tag=&active=) | POST create one (08-api.md §2).
import { NextResponse } from "next/server";
import { errorResponse, listItems, NO_STORE, readJsonBody, workflowResponse } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";
import type { WorkflowFile } from "@/lib/workflows/types";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const service = getWorkflowService();
    service.store.syncIndex();
    const url = new URL(request.url);
    const active = url.searchParams.get("active");
    const rows = service.store.list({
      ...(url.searchParams.get("q") ? { q: url.searchParams.get("q")! } : {}),
      ...(url.searchParams.get("tag") ? { tag: url.searchParams.get("tag")! } : {}),
      ...(active === "true" || active === "false" ? { active: active === "true" } : {}),
    });
    const sort = url.searchParams.get("sort");
    if (sort === "name") rows.sort((left, right) => left.name.localeCompare(right.name));
    return NextResponse.json({ items: listItems(service, rows), nextCursor: null }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    const service = getWorkflowService();
    const partial = (body.workflow && typeof body.workflow === "object" ? body.workflow : {}) as Partial<WorkflowFile> & Record<string, unknown>;
    const workflow = service.store.create({
      ...partial,
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(typeof body.projectCwd === "string" ? { meta: { ...(partial.meta ?? {}), projectCwd: body.projectCwd } } : {}),
    }, body.source === "import" ? "import" : "editor");
    return workflowResponse(service, workflow, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
