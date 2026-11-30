// [agentic-fork] GET list workflows (?q=&tag=&active=&scope=&project=) | POST create one, global or in a
// project's .pi/workflows (08-api.md §2).
import { NextResponse } from "next/server";
import { allowedProject, errorResponse, listItems, NO_STORE, readJsonBody, workflowResponse } from "@/lib/workflows/api";
import { WorkflowError } from "@/lib/workflows/errors";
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
      ...(url.searchParams.get("scope") === "global" || url.searchParams.get("scope") === "project" ? { scope: url.searchParams.get("scope") as "global" | "project" } : {}),
      ...(url.searchParams.get("project") ? { projectCwd: url.searchParams.get("project")! } : {}),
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
    let projectCwd: string | undefined;
    if (body.scope === "project") {
      if (typeof body.projectCwd !== "string" || !body.projectCwd.trim()) throw new WorkflowError("invalid_request", "projectCwd is required for a project workflow");
      projectCwd = await allowedProject(body.projectCwd, service);
    }
    const workflow = service.store.create({
      ...partial,
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(typeof body.projectCwd === "string" ? { meta: { ...(partial.meta ?? {}), projectCwd: body.projectCwd } } : {}),
    }, body.source === "import" ? "import" : "editor", projectCwd ? { projectCwd } : {});
    if (projectCwd) service.triggers.watchFiles();
    return workflowResponse(service, workflow, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
