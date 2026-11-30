import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import test from "node:test";
import { createJiti } from "jiti";

// P7 (11 §3): ctx.helpers.httpRequest, credentials applied without the node seeing them, OAuth2.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { performHttpRequest, sendHttpRequest } = await jiti.import("./request.ts");
const { requestWithCredential, testCredential } = await jiti.import("./auth.ts");
const { authorizationUrl, takePending, exchangeCode, oauth2Settings } = await jiti.import("./oauth2.ts");
const { credentialType } = await jiti.import("../credentials/types.ts");

/** A small service: echoes requests, issues and checks OAuth2 tokens. */
async function startServer(t) {
  const state = { tokens: new Set(["valid-token"]), issued: 0, lastToken: null, requests: [] };
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(request.url, "http://x");
    state.requests.push({ method: request.method, path: url.pathname, headers: request.headers, body });
    const json = (status, value) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (url.pathname === "/token") {
      const form = new URLSearchParams(body);
      state.lastToken = Object.fromEntries(form);
      state.lastAuth = request.headers.authorization;
      if (form.get("grant_type") === "authorization_code" && form.get("code") !== "the-code") return json(400, { error: "invalid_grant" });
      if (form.get("grant_type") === "refresh_token" && form.get("refresh_token") !== "refresh-1") return json(400, { error: "invalid_grant" });
      state.issued += 1;
      const token = `token-${state.issued}`;
      state.tokens.add(token);
      return json(200, { access_token: token, token_type: "bearer", expires_in: 3600, refresh_token: "refresh-1" });
    }
    if (url.pathname === "/protected") {
      const token = (request.headers.authorization ?? "").replace(/^Bearer /, "");
      return state.tokens.has(token) ? json(200, { ok: true, token }) : json(401, { error: "unauthorized" });
    }
    if (url.pathname === "/text") {
      response.writeHead(200, { "Content-Type": "text/plain" });
      return response.end("plain text");
    }
    if (url.pathname === "/fail") return json(500, { message: "boom" });
    return json(200, { method: request.method, query: Object.fromEntries(url.searchParams), headers: request.headers, body, contentType: request.headers["content-type"] ?? null });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, state };
}

const deps = (saved) => ({ save: (id, data) => saved.push({ id, data }), addSecret: () => {} });

test("requests: query arrays, JSON, form and multipart bodies, text, full response, status errors", async (t) => {
  const { base } = await startServer(t);
  let out = await performHttpRequest({ url: `${base}/echo`, qs: { a: 1, tag: ["x", "y"] } });
  assert.deepEqual(out.query, { a: "1", tag: "y" });
  out = await performHttpRequest({ method: "POST", url: `${base}/echo`, body: { hello: "world" } });
  assert.equal(out.contentType, "application/json");
  assert.deepEqual(JSON.parse(out.body), { hello: "world" });
  out = await performHttpRequest({ method: "POST", url: `${base}/echo`, form: { a: "1 2" } });
  assert.equal(out.body, "a=1+2");
  out = await performHttpRequest({ method: "POST", url: `${base}/echo`, formData: { note: "hi", file: { data: Buffer.from("abc"), fileName: "a.txt", mimeType: "text/plain" } } });
  assert.match(out.contentType, /^multipart\/form-data; boundary=/);
  assert.match(out.body, /filename="a.txt"[\s\S]*abc/);
  assert.equal(await performHttpRequest({ url: `${base}/text` }), "plain text");
  const full = await sendHttpRequest({ url: `${base}/fail`, ignoreHttpStatusErrors: true });
  assert.equal(full.statusCode, 500);
  assert.deepEqual(full.body, { message: "boom" });
  await assert.rejects(performHttpRequest({ url: `${base}/fail` }), (error) => error.code === "http_error" && error.httpCode === 500 && /boom/.test(error.message));
  await assert.rejects(performHttpRequest({ url: "file:///etc/passwd" }), /Only http and https/);
});

test("built-in credentials: header, basic, bearer, query", async (t) => {
  const { base } = await startServer(t);
  const call = (type, data) => requestWithCredential({ url: `${base}/echo`, credential: type }, { id: "c1", name: "c", type: credentialType(type), data }, deps([]));
  assert.equal((await call("httpHeaderAuth", { name: "X-Api-Key", value: "k123456" })).headers["x-api-key"], "k123456");
  assert.equal((await call("httpBasicAuth", { user: "ada", password: "pw" })).headers.authorization, `Basic ${Buffer.from("ada:pw").toString("base64")}`);
  assert.equal((await call("httpBearerAuth", { token: "tok" })).headers.authorization, "Bearer tok");
  assert.deepEqual((await call("httpQueryAuth", { name: "api_key", value: "q" })).query, { api_key: "q" });
});

test("a plugin type's authenticate() and test()", async (t) => {
  const { base } = await startServer(t);
  const type = { name: "demo.api", displayName: "Demo", description: "", properties: [], secretFields: ["key"], source: "plugin", remoteTest: true };
  const pluginModule = {
    apiVersion: 1, name: "api", displayName: "Demo", properties: [],
    authenticate: (data, request) => ({ ...request, headers: { ...request.headers, "X-Demo": `k-${data.key}` } }),
    test: { request: { url: `${base}/echo` } },
  };
  const out = await requestWithCredential({ url: `${base}/echo`, credential: "demo.api" }, { id: "c", name: "c", type, module: pluginModule, data: { key: "secret" } }, deps([]));
  assert.equal(out.headers["x-demo"], "k-secret");
  assert.deepEqual(await testCredential({ id: "c", name: "c", type, module: pluginModule, data: { key: "x" } }, deps([])), { ok: true, message: "The service accepted the credential" });
  const failing = { ...pluginModule, test: { request: { url: `${base}/fail` } } };
  assert.equal((await testCredential({ id: "c", name: "c", type, module: failing, data: {} }, deps([]))).ok, false);
});

test("OAuth2: client credentials fetch a token once, a 401 refreshes and retries, the code flow with PKCE", async (t) => {
  const { base, state } = await startServer(t);
  const type = credentialType("oAuth2Api");
  // Client credentials: no token yet → one is fetched and saved.
  const saved = [];
  const cc = { id: "cc", name: "cc", type, data: { grantType: "clientCredentials", accessTokenUrl: `${base}/token`, clientId: "id", clientSecret: "secret", authentication: "header" } };
  let out = await requestWithCredential({ url: `${base}/protected`, credential: "oAuth2Api" }, cc, deps(saved));
  assert.equal(out.ok, true);
  assert.equal(state.lastToken.grant_type, "client_credentials");
  assert.equal(state.lastAuth, `Basic ${Buffer.from("id:secret").toString("base64")}`);
  assert.equal(saved.length, 1);
  assert.equal(JSON.parse(saved[0].data.oauthTokenData).access_token, out.token);
  // The saved token is reused.
  await requestWithCredential({ url: `${base}/protected`, credential: "oAuth2Api" }, cc, deps(saved));
  assert.equal(state.issued, 1);

  // Authorization code: a revoked token gets refreshed after the 401, once.
  const code = { id: "ac", name: "ac", type, data: { grantType: "authorizationCode", accessTokenUrl: `${base}/token`, clientId: "id", clientSecret: "secret", authentication: "body", oauthTokenData: JSON.stringify({ access_token: "revoked", refresh_token: "refresh-1", expires_at: Date.now() + 3_600_000 }) } };
  const saved2 = [];
  out = await requestWithCredential({ url: `${base}/protected`, credential: "oAuth2Api" }, code, deps(saved2));
  assert.equal(out.ok, true);
  assert.equal(state.lastToken.grant_type, "refresh_token");
  assert.equal(state.lastToken.client_id, "id", "client credentials in the body");
  assert.equal(saved2.length, 1);
  // Without a token: connect first.
  await assert.rejects(requestWithCredential({ url: `${base}/protected`, credential: "oAuth2Api" }, { ...code, data: { ...code.data, oauthTokenData: "" } }, deps([])), (error) => error.code === "oauth2_reconnect");

  // The browser flow: state and PKCE challenge, then the code exchange with the verifier.
  const data = { grantType: "pkce", authUrl: "https://auth.example/authorize", accessTokenUrl: `${base}/token`, clientId: "id", scope: "read write", authQueryParameters: "prompt=consent" };
  const url = new URL(authorizationUrl(oauth2Settings(type, data), data, "cred-1", "https://pi.example/workflows/oauth2/callback"));
  assert.equal(url.searchParams.get("client_id"), "id");
  assert.equal(url.searchParams.get("scope"), "read write");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  const pending = takePending(url.searchParams.get("state"));
  assert.equal(pending.credentialId, "cred-1");
  assert.equal(createHash("sha256").update(pending.codeVerifier).digest("base64url"), url.searchParams.get("code_challenge"));
  assert.equal(takePending(url.searchParams.get("state")), undefined, "one-time state");
  const token = await exchangeCode(oauth2Settings(type, data), data, "the-code", pending.redirectUri, pending.codeVerifier);
  assert.match(token.access_token, /^token-/);
  assert.equal(state.lastToken.code_verifier, pending.codeVerifier);
  assert.equal(state.lastToken.redirect_uri, "https://pi.example/workflows/oauth2/callback");
});
