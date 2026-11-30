// [agentic-fork] GET the loaded workflow plugins with their node types and errors (11 §4).
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const service = getWorkflowService();
    return NextResponse.json({ plugins: service.plugins, registryErrors: service.registry.errors }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
