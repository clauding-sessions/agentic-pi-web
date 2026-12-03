import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { listProviders, queryUsage, type Registry } from "./auth.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function registry(overrides: Partial<Registry> = {}, auth: Awaited<ReturnType<Registry["getProviderAuth"]>> = { auth: { apiKey: "sk-api-secret" } }): Registry {
  const providers: Record<string, ReturnType<Registry["getProvider"]>> = {
    minimax: { id: "minimax", name: "MiniMax", baseUrl: "https://api.minimax.io/v1", auth: { apiKey: { login: () => {} } }, getModels: () => [{}, {}] },
    corp: { id: "corp", name: "Corp", auth: { oauth: { name: "Corp SSO" } }, getModels: () => [{ baseUrl: "https://ai.corp.test/v1" }] },
    broken: { id: "broken", name: "Broken", auth: { apiKey: {} }, getModels: () => { throw new Error("no"); } },
  };
  return {
    getModelsOfType: (type) => (type === "chat" ? [{ provider: "minimax" }, { provider: "corp" }, { provider: "gone" }] : []),
    getRegisteredProviderIds: () => ["corp"],
    getProvider: (id) => providers[id],
    getProviderAuthStatus: (id) => (id === "minimax" ? { configured: true, source: "stored" } : { configured: false }),
    getProviderAuth: async () => auth,
    ...overrides,
  };
}

test("lists the providers pi composed, with sign-in methods, status and model counts", () => {
  assert.deepEqual(listProviders(registry(), ["broken", "unknown"]), [
    { id: "minimax", name: "MiniMax", hasApiKeyLogin: true, hasOAuth: false, status: { configured: true, source: "stored" }, modelCount: 2 },
    { id: "corp", name: "Corp", hasApiKeyLogin: false, hasOAuth: true, oauthName: "Corp SSO", status: { configured: false }, modelCount: 1 },
    { id: "broken", name: "Broken", hasApiKeyLogin: false, hasOAuth: false, status: { configured: false }, modelCount: 0 },
  ]);
});

test("the usage query sends pi's key only to the provider's own origin, picking the endpoint by key", async () => {
  const seen: { url: string; authorization: string | null; redirect: unknown }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, authorization: new Headers(init.headers).get("authorization"), redirect: init.redirect });
    return new Response(JSON.stringify({ ok: 1 }));
  }) as typeof fetch;
  const query = { providerId: "minimax", url: "https://api.minimax.io/v1/token_plan/remains", keyPrefixUrl: { prefix: "sk-api-", url: "https://api.minimax.io/account/query_balance" } };
  assert.deepEqual(await queryUsage(registry(), query), { status: "ready", payload: { ok: 1 } });
  assert.deepEqual(seen, [{ url: "https://api.minimax.io/account/query_balance", authorization: "Bearer sk-api-secret", redirect: "error" }]);

  // Another origin, or a resolved base URL elsewhere (a proxy): nothing is sent.
  for (const [r, q] of [
    [registry(), { ...query, url: "https://evil.test/x" }],
    [registry(), { ...query, keyPrefixUrl: { prefix: "sk-", url: "https://evil.test/x" } }],
    [registry(), { ...query, url: "http://api.minimax.io/v1/x" }],
    [registry({}, { auth: { apiKey: "k", baseUrl: "https://proxy.test/v1" } }), query],
    [registry(), { ...query, providerId: "unknown" }],
  ] as const) {
    assert.deepEqual(await queryUsage(r, q), { status: "query-failed" });
  }
  assert.equal(seen.length, 1);
  assert.deepEqual(await queryUsage(registry({ getProviderAuth: async () => undefined }), query), { status: "not-connected" });
  assert.deepEqual(await queryUsage(registry({ getProviderAuth: () => Promise.reject(new Error("refresh failed")) }), query), { status: "auth-unavailable" });
});

test("an answer that is an error, too large or not an object is a failed query", async () => {
  const query = { providerId: "corp", url: "https://ai.corp.test/usage" };
  for (const response of [new Response("{}", { status: 401 }), new Response("x".repeat(70_000)), new Response("[1]"), new Response("not json")]) {
    globalThis.fetch = (async () => response) as unknown as typeof fetch;
    assert.deepEqual(await queryUsage(registry(), query), { status: "query-failed" });
  }
});
