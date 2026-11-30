// [agentic-fork] GET/PUT the global $vars, PUT replaces the whole list (08-api.md §5).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ items: getWorkflowService().settings.variables() }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const body = await readJsonBody(request);
    if (!Array.isArray(body.items)) return apiError("invalid_request", "items is required");
    const items = body.items.map((item) => ({
      key: String((item as { key?: unknown })?.key ?? ""),
      value: String((item as { value?: unknown })?.value ?? ""),
    }));
    try {
      const service = getWorkflowService();
      const saved = service.settings.replaceVariables(items);
      service.executions.audit("variables_changed", { data: { keys: saved.map((item) => item.key) } }); // 12 §7: keys, not values
      return NextResponse.json({ items: saved }, { headers: NO_STORE });
    } catch (error) {
      return apiError("invalid_request", error instanceof Error ? error.message : String(error));
    }
  } catch (error) {
    return errorResponse(error);
  }
}
