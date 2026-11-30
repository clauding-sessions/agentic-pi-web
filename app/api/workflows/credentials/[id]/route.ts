// [agentic-fork] GET masked ("__secret__") | PUT { name?, data? } ("__secret__" keeps a value) |
// DELETE (409 credential_in_use unless ?force=1) one credential (08-api.md §5).
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { credentialUsage } from "@/lib/workflows/credentials/usage";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    if (!service.credentials.summary(id)) return apiError("not_found", "Credential not found");
    return NextResponse.json(service.credentials.masked(id), { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const body = await readJsonBody(request, 1024 * 1024);
    const service = getWorkflowService();
    if (!service.credentials.summary(id)) return apiError("not_found", "Credential not found");
    const updated = service.credentials.update(id, { ...(body.name !== undefined ? { name: body.name } : {}), ...(body.data !== undefined ? { data: body.data } : {}) });
    service.executions.audit("credential_updated", { credentialId: id });
    return NextResponse.json({ id: updated.id, name: updated.name, type: updated.type }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    if (!service.credentials.summary(id)) return apiError("not_found", "Credential not found");
    const usedBy = credentialUsage(service.store).get(id) ?? [];
    if (usedBy.length && new URL(request.url).searchParams.get("force") !== "1") {
      return apiError("credential_in_use", `The credential is used by ${usedBy.length} workflow(s)`, 409, { usedBy });
    }
    service.credentials.delete(id);
    service.executions.audit("credential_deleted", { credentialId: id });
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
