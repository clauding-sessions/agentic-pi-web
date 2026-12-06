/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read JSON answers by path */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { decryptCredential, parseKey, workflowsKeyPath } from "@pi2web/workflows/credentials/store";
import { DONE_SCRIPT_HASH } from "../views/oauth2-done-page.ts";
import { workflowsApp } from "../test-support.ts";

/** A credential's stored data as the engine reads it: decrypted from the state folder's database. */
function storedCredential(stateDir: string, id: string): Record<string, unknown> {
  const db = new DatabaseSync(join(stateDir, "workflows.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT type, data_encrypted FROM credentials WHERE id = ?").get(id) as { type: string; data_encrypted: Uint8Array };
    const key = parseKey(readFileSync(workflowsKeyPath(stateDir), "utf8"));
    assert.ok(key, "the credential key is readable");
    return decryptCredential(key, id, row.type, row.data_encrypted);
  } finally {
    db.close();
  }
}

/** The popup's last page: its outcome for the dialog, and a CSP that runs only its own script. */
async function donePage(response: Response) {
  const html = await response.text();
  const csp = response.headers.get("content-security-policy") ?? "";
  const script = /<script>([^<]*)<\/script>/.exec(html)?.[1] ?? "";
  assert.equal(`sha256-${createHash("sha256").update(script).digest("base64")}`, DONE_SCRIPT_HASH);
  assert.match(csp, new RegExp(`script-src '${DONE_SCRIPT_HASH.replace(/[+/]/g, "\\$&")}'`));
  assert.match(csp, /default-src 'none'/);
  assert.match(script, /new BroadcastChannel\("pi-workflow-oauth2"\)/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const attribute = (name: string) => new RegExp(`data-${name}="([^"]*)"`).exec(html)?.[1];
  return { html, ok: attribute("ok") === "1", message: attribute("message"), credentialId: attribute("credential-id") };
}

const json = async (res: Response | Promise<Response>) => {
  const r = await res;
  return { status: r.status, body: (await r.json()) as any };
};

/** A token endpoint on 127.0.0.1 that records each form it gets and answers with a token, or with `refusal` (HTTP 400). */
async function fakeProvider(t: { after(fn: () => unknown): void }, refusal?: Record<string, string>) {
  const forms: Record<string, string>[] = [];
  const server = createServer((request: IncomingMessage, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      forms.push(Object.fromEntries(new URLSearchParams(body)));
      response.writeHead(refusal ? 400 : 200, { "content-type": "application/json" });
      response.end(JSON.stringify(refusal ?? { access_token: "token-1", token_type: "bearer", expires_in: 3600 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { forms, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test("OAuth2 sign-in: the redirect carries state and PKCE, the callback exchanges the code once and keeps the token", async (t) => {
  const provider = await fakeProvider(t);
  const { call, stateDir } = await workflowsApp(t);
  const created = await json(call("/api/workflows/credentials", {
    name: "Provider <b>",
    type: "oAuth2Api",
    data: {
      authUrl: `${provider.origin}/authorize`,
      accessTokenUrl: `${provider.origin}/token`,
      clientId: "client",
      clientSecret: "secret",
      scope: "read",
      grantType: "pkce",
    },
  }));
  assert.equal(created.status, 201);
  const id = created.body.id;

  const start = await call(`/workflows/oauth2/auth?credentialId=${id}`);
  assert.equal(start.status, 302);
  const authorize = new URL(start.headers.get("location") ?? "");
  assert.equal(authorize.origin, provider.origin);
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  const state = authorize.searchParams.get("state") ?? "";
  assert.ok(state.length >= 32);
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  assert.equal(callback.pathname, "/workflows/oauth2/callback");

  // The provider sends the browser back with the code.
  const back = await call(`${callback.pathname}?code=the-code&state=${state}`);
  assert.equal(back.status, 200);
  const page = await donePage(back);
  assert.deepEqual([page.ok, page.credentialId, page.message], [true, id, "“Provider &#60;b&#62;” is connected."]);
  assert.ok(!page.html.includes("<b>"), "the name is escaped");
  assert.equal(provider.forms.length, 1);
  const token = JSON.parse(String(storedCredential(stateDir, id).oauthTokenData));
  assert.equal(token.access_token, "token-1");
  assert.equal(token.token_type, "bearer");
  assert.ok(token.expires_at > Date.now());
  assert.equal(provider.forms[0]?.grant_type, "authorization_code");
  assert.equal(provider.forms[0]?.code, "the-code");
  const verifier = provider.forms[0]?.code_verifier ?? "";
  assert.equal(createHash("sha256").update(verifier).digest("base64url"), authorize.searchParams.get("code_challenge"));

  // The state is one-time: the same callback again is refused and reaches the provider no more.
  assert.equal((await call(`${callback.pathname}?code=the-code&state=${state}`)).status, 400);
  assert.equal(provider.forms.length, 1);
});

test("OAuth2 sign-in: a provider's refusal, an unknown state and a client-credentials credential get a short answer", async (t) => {
  const provider = await fakeProvider(t);
  const { call } = await workflowsApp(t);
  const pkce = await json(call("/api/workflows/credentials", {
    name: "Refused",
    type: "oAuth2Api",
    data: { authUrl: `${provider.origin}/authorize`, accessTokenUrl: `${provider.origin}/token`, clientId: "c", clientSecret: "s", grantType: "authorizationCode" },
  }));
  const start = await call(`/workflows/oauth2/auth?credentialId=${pkce.body.id}`);
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
  const refused = await call(`/workflows/oauth2/callback?error=access_denied&error_description=Client%20xyz%20blocked&state=${state}`);
  assert.equal(refused.status, 400);
  const page = await donePage(refused);
  assert.deepEqual([page.ok, page.credentialId], [false, pkce.body.id]);
  assert.match(page.message ?? "", /did not grant access\. \(access_denied\)/, "an RFC 6749 code is shown");
  assert.ok(!/xyz/.test(page.html), "the provider's description is not echoed");
  assert.equal(provider.forms.length, 0);
  const again = await call(`/workflows/oauth2/auth?credentialId=${pkce.body.id}`);
  const unlisted = await call(`/workflows/oauth2/callback?error=blocked_for_xyz&state=${new URL(again.headers.get("location") ?? "").searchParams.get("state") ?? ""}`);
  assert.equal((await donePage(unlisted)).message, "The provider did not grant access.", "a code RFC 6749 does not list is not shown");

  assert.equal((await call("/workflows/oauth2/callback?code=x&state=never-issued")).status, 400);
  assert.equal((await call("/workflows/oauth2/auth?credentialId=missing")).status, 400);

  const machine = await json(call("/api/workflows/credentials", {
    name: "Machine",
    type: "oAuth2Api",
    data: { authUrl: `${provider.origin}/authorize`, accessTokenUrl: `${provider.origin}/token`, clientId: "c", clientSecret: "s", grantType: "clientCredentials" },
  }));
  const none = await call(`/workflows/oauth2/auth?credentialId=${machine.body.id}`);
  assert.equal(none.status, 400);
  assert.match((await donePage(none)).message ?? "", /needs no sign-in/);
});

test("OAuth2 sign-in: a refused token request shows the RFC 6749 code, never the provider's description (T9.5/9)", async (t) => {
  const provider = await fakeProvider(t, { error: "invalid_grant", error_description: "code abc123 expired" });
  const { call } = await workflowsApp(t);
  const credential = await json(call("/api/workflows/credentials", {
    name: "Expired",
    type: "oAuth2Api",
    data: { authUrl: `${provider.origin}/authorize`, accessTokenUrl: `${provider.origin}/token`, clientId: "c", clientSecret: "s", grantType: "authorizationCode" },
  }));
  const start = await call(`/workflows/oauth2/auth?credentialId=${credential.body.id}`);
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
  const failed = await call(`/workflows/oauth2/callback?code=the-code&state=${state}`);
  assert.equal(failed.status, 502);
  const page = await donePage(failed);
  assert.equal(page.message, "The provider did not issue a token. (invalid_grant)");
  assert.ok(!/abc123/.test(page.html));
});
