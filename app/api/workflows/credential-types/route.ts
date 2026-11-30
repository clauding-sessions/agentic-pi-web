// [agentic-fork] GET credential types with their form properties (08-api.md §5): built-in and the
// loaded plugins' (P7), and the redirect URL to register with OAuth2 services.
import { NextResponse } from "next/server";
import { errorResponse, NO_STORE, webhookBase } from "@/lib/workflows/api";
import { oauthRedirectUri } from "@/lib/workflows/http/oauth2";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  try {
    const service = getWorkflowService();
    return NextResponse.json({ types: service.registry.credentialTypes(), oauthRedirectUrl: oauthRedirectUri(webhookBase(service, request)) }, { headers: NO_STORE });
  } catch (error) {
    return errorResponse(error);
  }
}
