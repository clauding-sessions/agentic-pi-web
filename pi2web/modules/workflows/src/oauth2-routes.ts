// The browser sign-in of an OAuth2 credential (authorization code, PKCE): `auth` sends the user to
// the provider, `callback` takes the code back, exchanges it and keeps the token in the credential.
// Both sit on the admin origin behind the login, not under /api: the provider's redirect is a
// cross-site navigation. The state is one-time (http/oauth2.ts); the answers are short text.
import type { App } from "@pi2web/server";
import { WorkflowError } from "@pi2web/workflows";
import { authorizationUrl, exchangeCode, oauth2Settings, oauthRedirectUri, takePending } from "@pi2web/workflows/http/oauth2";
import { adminBase, type RouteDeps } from "./http.ts";

export const OAUTH2_PATHS = [/^\/workflows\/oauth2\/(auth|callback)$/];

export function oauth2Routes(app: App, deps: RouteDeps): void {
  app.get("/workflows/oauth2/auth", async (c) => {
    const credentialId = c.req.query("credentialId") ?? "";
    const service = deps.service();
    try {
      const { summary, data } = service.credentials.decrypt(credentialId);
      const type = service.registry.credentialType(summary.type);
      if (!type) return c.text("The credential type is not loaded.", 400);
      const settings = oauth2Settings(type, data);
      if (settings.grantType === "clientCredentials") return c.text("This credential signs in without a browser: it needs no sign-in.", 400);
      const redirectUri = oauthRedirectUri(adminBase(c.req.raw));
      return c.redirect(authorizationUrl(settings, data, credentialId, redirectUri), 302);
    } catch (error) {
      if (error instanceof WorkflowError) return c.text(error.message, 400);
      throw error;
    }
  });

  app.get("/workflows/oauth2/callback", async (c) => {
    // One-time: the state is gone after this call, whatever the provider sent.
    const pending = takePending(c.req.query("state") ?? "");
    if (!pending) return c.text("The sign-in expired or was already used. Start it again from the credential.", 400);
    const code = c.req.query("code");
    if (!code || c.req.query("error")) return c.text("The provider did not grant access.", 400);

    const service = deps.service();
    try {
      const { summary, data } = service.credentials.decrypt(pending.credentialId);
      const type = service.registry.credentialType(summary.type);
      if (!type) return c.text("The credential type is not loaded.", 400);
      const token = await exchangeCode(oauth2Settings(type, data), data, code, pending.redirectUri, pending.codeVerifier);
      service.credentials.update(pending.credentialId, { data: { ...data, oauthTokenData: JSON.stringify(token) } });
    } catch (error) {
      if (error instanceof WorkflowError && error.code === "missing_credential") return c.text("The credential does not exist any more.", 404);
      // The provider's answer may name the client or the code: it is not echoed.
      return c.text("The provider did not issue a token.", 502);
    }
    return c.text("Signed in. You can close this window.");
  });
}
