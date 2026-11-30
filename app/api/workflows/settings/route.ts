// [agentic-fork] GET/PUT global workflow settings (08-api.md §6).
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(getWorkflowService().settings.get(), { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const body = await readJsonBody(request);
    const service = getWorkflowService();
    const settings = service.settings.update(body);
    service.executions.audit("settings_changed", { data: { keys: Object.keys(body).sort() } }); // 12 §7: names, not values
    return NextResponse.json(settings, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
