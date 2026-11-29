// [agentic-fork] POST { nodeType, method, parameters, cwd? } dynamic parameter options (08-api.md §4).
// `projects` and `workflows` (those with an Execute Workflow Trigger); models come from GET /api/models, which already scopes and orders them.
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { projectOptions } from "@/lib/workflows/editor-helpers";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    switch (body.method) {
      case "projects":
        return NextResponse.json({ options: await projectOptions() }, { headers: NO_STORE });
      case "workflows": {
        const { getWorkflowService } = await import("@/lib/workflows/service");
        const service = getWorkflowService();
        const options = service.store.list()
          .filter((row) => row.triggerTypes.includes("pi.executeWorkflowTrigger"))
          .map((row) => ({ name: row.name, value: row.id, description: row.id }));
        return NextResponse.json({ options }, { headers: NO_STORE });
      }
      default:
        return apiError("invalid_request", `Unknown options method "${String(body.method)}"`);
    }
  } catch (error) {
    return errorResponse(error);
  }
}
