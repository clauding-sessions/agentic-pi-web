// The browser sign-in of an OAuth2 credential (authorization code, PKCE): `auth` sends the user to
// the provider, `callback` takes the code back, exchanges it and keeps the token in the credential.
// Both sit on the admin origin behind the login, not under /api: the provider's redirect is a
// cross-site navigation. The state is one-time (http/oauth2.ts). Every answer is a short page that
// tells the credential dialog how the sign-in ended.
import { createHash } from "node:crypto";
import type { Context } from "hono";
import type { App } from "@pi2web/server";
import { WorkflowError } from "@pi2web/workflows";
import { authorizationUrl, exchangeCode, oauth2Settings, oauthRedirectUri, takePending } from "@pi2web/workflows/http/oauth2";
import { adminBase, type RouteDeps } from "./http.ts";

export const OAUTH2_PATHS = [/^\/workflows\/oauth2\/(auth|callback)$/];

/** The channel the credential dialog listens on, and the message it gets. */
export const OAUTH2_CHANNEL = "pi-workflow-oauth2";

// Not window.opener: the pages' Cross-Origin-Opener-Policy (same-origin) cuts the popup off from the
// dialog's window once it visits the provider. A BroadcastChannel reaches every window of this origin.
// The script is fixed (its hash goes into the CSP); the outcome is in data attributes.
const DONE_SCRIPT = `const r=document.getElementById("r").dataset;new BroadcastChannel("${OAUTH2_CHANNEL}").postMessage({type:"${OAUTH2_CHANNEL}",ok:r.ok==="1",message:r.message,credentialId:r.credentialId});if(r.ok==="1")setTimeout(()=>close(),800);`;
export const DONE_SCRIPT_HASH = `sha256-${createHash("sha256").update(DONE_SCRIPT).digest("base64")}`;
const DONE_CSP = `default-src 'none'; script-src '${DONE_SCRIPT_HASH}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** The page the popup ends on: the outcome for a person, and for the dialog through the channel. */
function done(c: Context, status: 200 | 400 | 404 | 502, message: string, credentialId = ""): Response {
  const ok = status === 200;
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${ok ? "Connected" : "Not connected"}</title>
<body style="font:15px system-ui;margin:40px"><p id="r" data-ok="${ok ? "1" : "0"}" data-message="${escapeHtml(message)}" data-credential-id="${escapeHtml(credentialId)}">${escapeHtml(message)}</p><p>You can close this window.</p>
<script>${DONE_SCRIPT}</script></body>`;
  c.header("Content-Security-Policy", DONE_CSP);
  c.header("Cache-Control", "no-store");
  return c.html(html, status);
}

export function oauth2Routes(app: App, deps: RouteDeps): void {
  app.get("/workflows/oauth2/auth", async (c) => {
    const credentialId = c.req.query("credentialId") ?? "";
    const service = deps.service();
    try {
      const { summary, data } = service.credentials.decrypt(credentialId);
      const type = service.registry.credentialType(summary.type);
      if (!type) return done(c, 400, "The credential type is not loaded.", credentialId);
      const settings = oauth2Settings(type, data);
      if (settings.grantType === "clientCredentials") return done(c, 400, "This credential signs in without a browser: it needs no sign-in.", credentialId);
      const redirectUri = oauthRedirectUri(adminBase(c.req.raw));
      return c.redirect(authorizationUrl(settings, data, credentialId, redirectUri), 302);
    } catch (error) {
      if (error instanceof WorkflowError) return done(c, 400, error.message, credentialId);
      throw error;
    }
  });

  app.get("/workflows/oauth2/callback", async (c) => {
    // One-time: the state is gone after this call, whatever the provider sent.
    const pending = takePending(c.req.query("state") ?? "");
    if (!pending) return done(c, 400, "The sign-in expired or was already used. Start it again from the credential.");
    const code = c.req.query("code");
    if (!code || c.req.query("error")) return done(c, 400, "The provider did not grant access.", pending.credentialId);

    const service = deps.service();
    try {
      const { summary, data } = service.credentials.decrypt(pending.credentialId);
      const type = service.registry.credentialType(summary.type);
      if (!type) return done(c, 400, "The credential type is not loaded.", pending.credentialId);
      const token = await exchangeCode(oauth2Settings(type, data), data, code, pending.redirectUri, pending.codeVerifier);
      service.credentials.update(pending.credentialId, { data: { ...data, oauthTokenData: JSON.stringify(token) } });
      return done(c, 200, `“${summary.name}” is connected.`, pending.credentialId);
    } catch (error) {
      if (error instanceof WorkflowError && error.code === "missing_credential") return done(c, 404, "The credential does not exist any more.");
      // The provider's answer may name the client or the code: it is not echoed.
      return done(c, 502, "The provider did not issue a token.", pending.credentialId);
    }
  });
}
