// [agentic-fork] GET the workflow's open builder proposal (08-api.md §7).
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    getWorkflowService().store.require(id);
    const { getProposal } = await import("@/lib/workflows/builder/host");
    const proposal = getProposal(id);
    return NextResponse.json(proposal ? {
      proposal: { id: proposal.id, summary: proposal.summary, workflow: proposal.workflow, diff: proposal.diff, issues: proposal.issues, baseVersionId: proposal.baseVersionId, createdAt: proposal.createdAt },
    } : {}, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
