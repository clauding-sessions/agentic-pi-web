// [agentic-fork] POST prune now (01 §5) with the current settings; pruning also runs hourly.
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    return NextResponse.json(await getWorkflowService().prune(), { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
