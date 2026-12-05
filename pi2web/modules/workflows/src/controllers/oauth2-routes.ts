// The browser sign-in of an OAuth2 credential: `auth` sends the user to the
// provider, `callback` takes the code back. Both sit on the admin origin
// behind the login, not under /api: the provider's redirect is a cross-site
// navigation. Every answer but the redirect is a short page that tells the
// credential dialog how the sign-in ended.
import type { Context } from "hono";
import type { App } from "@pi2web/server";
import type { OAuth2SignIn, SignInOutcome } from "../services/oauth2-sign-in.ts";
import { DONE_CSP, oauth2DonePage } from "../views/oauth2-done-page.ts";
import { adminBase } from "./http.ts";

export const OAUTH2_PATHS = [/^\/workflows\/oauth2\/(auth|callback)$/];

const STATUS = { connected: 200, refused: 400, missing: 404, failed: 502 } as const;

function answer(c: Context, outcome: SignInOutcome): Response {
  if (outcome.kind === "redirect") return c.redirect(outcome.url, 302);
  c.header("Content-Security-Policy", DONE_CSP);
  c.header("Cache-Control", "no-store");
  return c.html(oauth2DonePage(outcome.kind === "connected", outcome.message, outcome.credentialId), STATUS[outcome.kind]);
}

export function oauth2Routes(app: App, signIn: OAuth2SignIn): void {
  app.get("/workflows/oauth2/auth", (c) => answer(c, signIn.start(c.req.query("credentialId") ?? "", adminBase(c.req.raw))));

  app.get("/workflows/oauth2/callback", async (c) =>
    answer(c, await signIn.finish(c.req.query("state") ?? "", c.req.query("code"), c.req.query("error"))),
  );
}
