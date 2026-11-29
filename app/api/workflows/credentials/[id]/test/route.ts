// [agentic-fork] POST test a credential (08-api.md §5): it decrypts and its required fields are set.
// The webhook credential types authenticate incoming calls, so there is no remote end to ask.
import { NextResponse } from "next/server";
import { apiError, errorResponse, NO_STORE } from "@/lib/workflows/api";
import { credentialType } from "@/lib/workflows/credentials/types";
import { matchesDisplayOptions } from "@/lib/workflows/parameters";
import { getWorkflowService } from "@/lib/workflows/service";
import type { Params } from "@/lib/workflows/types";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const service = getWorkflowService();
    if (!service.credentials.summary(id)) return apiError("not_found", "Credential not found");
    let decrypted;
    try {
      decrypted = service.credentials.decrypt(id);
    } catch (error) {
      return NextResponse.json({ ok: false, message: error instanceof Error ? error.message : String(error) }, { headers: NO_STORE });
    }
    const type = credentialType(decrypted.summary.type);
    const missing = (type?.properties ?? [])
      .filter((property) => property.required && matchesDisplayOptions(property.displayOptions, decrypted.data as Params))
      .filter((property) => decrypted.data[property.name] === undefined || decrypted.data[property.name] === "")
      .map((property) => property.displayName);
    return NextResponse.json(missing.length
      ? { ok: false, message: `Missing: ${missing.join(", ")}` }
      : { ok: true, message: "The credential is complete and can be decrypted" }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
