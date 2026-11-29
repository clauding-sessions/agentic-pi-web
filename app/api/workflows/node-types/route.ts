// [agentic-fork] GET the node catalog with parameter schemas (08-api.md §4).
import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { registry } = getWorkflowService();
    return NextResponse.json({ nodeTypes: registry.describe(), registryErrors: registry.errors }, { headers: { "Cache-Control": "no-cache" } });
  } catch (error) {
    return errorResponse(error);
  }
}
