// [agentic-fork] GET ?credentialId= starts the OAuth2 authorization of a workflow credential (P7, 11 §3):
// redirects to the provider. A page route behind the password, not /api: the provider's redirect
// back is a cross-site navigation, which /api refuses (proxy.ts).
import { NextResponse } from "next/server";
import { isOAuth2Type } from "@/lib/workflows/credentials/types";
import { webhookBase } from "@/lib/workflows/api";
import { authorizationUrl, oauth2Settings, oauthRedirectUri } from "@/lib/workflows/http/oauth2";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("credentialId") ?? "";
  try {
    const service = getWorkflowService();
    const { summary, data } = service.credentials.decrypt(id);
    const type = service.registry.credentialType(summary.type);
    if (!type || !isOAuth2Type(type)) return new NextResponse("Not an OAuth2 credential", { status: 400 });
    const settings = oauth2Settings(type, data);
    if (settings.grantType === "clientCredentials") return new NextResponse("Client credentials need no authorization: use Test", { status: 400 });
    const url = authorizationUrl(settings, data, id, oauthRedirectUri(webhookBase(service, request)));
    return NextResponse.redirect(url, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return new NextResponse(error instanceof Error ? error.message : String(error), { status: 400 });
  }
}
