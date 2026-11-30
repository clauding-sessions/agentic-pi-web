// [agentic-fork] GET/PUT { rows } the workflow's evaluation dataset (P6): rows of { name?, input, expected? }.
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    service.store.require(id);
    return NextResponse.json(service.evaluations.dataset(id), { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request, 4 * 1024 * 1024);
    const service = getWorkflowService();
    service.store.require(id);
    const saved = service.evaluations.saveDataset(id, body.rows);
    service.executions.audit("evaluation_dataset_saved", { workflowId: id, data: { rows: saved.rows.length } });
    return NextResponse.json(saved, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
