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
    return NextResponse.json(getWorkflowService().settings.update(body), { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
