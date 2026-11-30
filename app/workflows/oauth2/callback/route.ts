// [agentic-fork] GET the provider's redirect after an OAuth2 authorization (P7): checks the one-time
// state, exchanges the code (with the PKCE verifier) and stores the token in the credential.
import { NextResponse } from "next/server";
import { isOAuth2Type } from "@/lib/workflows/credentials/types";
import { exchangeCode, oauth2Settings, takePending } from "@/lib/workflows/http/oauth2";
import { getWorkflowService } from "@/lib/workflows/service";

export const dynamic = "force-dynamic";

function page(ok: boolean, message: string): NextResponse {
  const escaped = message.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
  const payload = JSON.stringify({ type: "pi-workflow-oauth2", ok, message });
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${ok ? "Connected" : "Not connected"}</title>
<body style="font:15px system-ui;margin:40px;color:${ok ? "#14532d" : "#7f1d1d"}"><p>${escaped}</p><p>You can close this window.</p>
<script>try{window.opener&&window.opener.postMessage(${payload.replace(/</g, "\\u003c")},location.origin)}catch(e){}${ok ? "setTimeout(function(){window.close()},800)" : ""}</script></body>`;
  return new NextResponse(html, { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const pending = takePending(params.get("state") ?? "");
  if (!pending) return page(false, "The authorization expired or was already used. Start it again from the credential.");
  if (params.get("error")) return page(false, `The service refused: ${params.get("error_description") ?? params.get("error")}`);
  const code = params.get("code");
  if (!code) return page(false, "The service sent no code.");
  try {
    const service = getWorkflowService();
    const { summary, data } = service.credentials.decrypt(pending.credentialId);
    const type = service.registry.credentialType(summary.type);
    if (!type || !isOAuth2Type(type)) return page(false, "Not an OAuth2 credential.");
    const token = await exchangeCode(oauth2Settings(type, data), data, code, pending.redirectUri, pending.codeVerifier);
    service.credentials.update(pending.credentialId, { data: { oauthTokenData: JSON.stringify(token) } });
    service.executions.audit("credential_connected", { data: { credentialId: pending.credentialId } });
    return page(true, `“${summary.name}” is connected.`);
  } catch (error) {
    return page(false, error instanceof Error ? error.message : String(error));
  }
}
