// [agentic-fork] GET ?type= credentials without values | POST { name, type, data } (08-api.md §5).
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE, readJsonBody } from "@/lib/workflows/api";
import { credentialUsage } from "@/lib/workflows/credentials/usage";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const service = getWorkflowService();
    const type = new URL(request.url).searchParams.get("type") ?? undefined;
    const usage = credentialUsage(service.store);
    const items = service.credentials.list(type).map((credential) => ({ ...credential, usedBy: usage.get(credential.id) ?? [] }));
    return NextResponse.json({ items, keyStatus: service.credentials.keyStatus() }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request, 1024 * 1024);
    const service = getWorkflowService();
    const created = service.credentials.create({ name: body.name, type: body.type, data: body.data });
    service.executions.audit("credential_created", { credentialId: created.id, data: { type: created.type } });
    return NextResponse.json({ id: created.id, name: created.name, type: created.type }, { status: 201, headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
