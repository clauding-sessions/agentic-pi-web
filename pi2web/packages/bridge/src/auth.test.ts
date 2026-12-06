import assert from "node:assert/strict";
import { test } from "node:test";
import { listProviders, queryUsage } from "./auth.ts";
import type { ModelRegistryView, ProviderView } from "./pi-api.ts";

function registry(providers: ProviderView[], auth: Record<string, { apiKey?: string; headers?: Record<string, string>; baseUrl?: string } | undefined> = {}): ModelRegistryView {
  return {
    find: () => undefined,
    streamSimple: () => {
      throw new Error("not used");
    },
    getAll: () => [{ provider: "openai" }, { provider: "openai" }, { provider: "deepseek" }],
    getModelsOfType: (type) => (type === "classifier" ? [{ provider: "typesafe" }] : []),
    getRegisteredProviderIds: () => ["local"],
    getProvider: (id) => providers.find((p) => p.id === id),
    getProviderAuthStatus: (id) => (id === "openai" ? { configured: true, source: "stored" } : { configured: false }),
    getProviderAuth: async (id) => (auth[id] ? { auth: auth[id] } : undefined),
    getProviderDisplayName: (id) => providers.find((p) => p.id === id)?.name ?? id,
    refresh: async () => ({ aborted: false, errors: new Map() }),
  };
}

const provider = (id: string, extra: Partial<ProviderView> = {}): ProviderView => ({ id, name: id.toUpperCase(), auth: { apiKey: { name: "key", login: () => {} } }, getModels: () => [], ...extra });

test("providers come from every model type and the extensions' registrations, with login methods and status", () => {
  const list = listProviders(
    registry([
      provider("openai", { auth: { apiKey: { login: () => {} }, oauth: { name: "ChatGPT" } } }),
      provider("deepseek"),
      provider("typesafe", { auth: { apiKey: { name: "env" } } }),
      provider("local"),
      provider("llama.cpp"),
    ]),
    // pi's runtime knows llama.cpp before it has a model; an id no provider answers for is left out.
    ["llama.cpp", "gone"],
  );
  assert.deepEqual(list.map((p) => [p.id, p.hasApiKeyLogin, p.hasOAuth, p.oauthName, p.status.configured, p.modelCount]), [
    ["deepseek", true, false, undefined, false, 1],
    ["llama.cpp", true, false, undefined, false, 0],
    ["local", true, false, undefined, false, 0],
    ["openai", true, true, "ChatGPT", true, 2],
    ["typesafe", false, false, undefined, false, 0],
  ]);
});

test("usage is asked at the provider's own endpoint with pi's credential, and nowhere else", async () => {
  const seen: { url: string; auth: string | null; redirect: RequestInit["redirect"] }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), redirect: init?.redirect });
    return new Response(JSON.stringify({ balance_infos: [] }));
  }) as typeof fetch;
  const reg = registry([provider("deepseek", { baseUrl: "https://api.deepseek.com/v1" }), provider("openrouter", { baseUrl: "https://proxy.example.com" })], {
    deepseek: { apiKey: "sk-1" },
    openrouter: { apiKey: "sk-2" },
  });
  assert.deepEqual(await queryUsage(reg, "deepseek", fetchImpl), { status: "ready", payload: { balance_infos: [] } });
  assert.deepEqual(seen, [{ url: "https://api.deepseek.com/user/balance", auth: "Bearer sk-1", redirect: "error" }]);
  // A provider pointed at another host, or one without an adapter, is never asked.
  assert.deepEqual(await queryUsage(reg, "openrouter", fetchImpl), { status: "query-failed" });
  assert.deepEqual(await queryUsage(reg, "anthropic", fetchImpl), { status: "query-failed" });
  assert.deepEqual(await queryUsage(reg, "constructor", fetchImpl), { status: "query-failed" });
  assert.equal(seen.length, 1);
});

test("without a credential, or with an answer that is not a small object, usage is unavailable", async () => {
  const reg = registry([provider("deepseek", { baseUrl: "https://api.deepseek.com" })], {});
  assert.deepEqual(await queryUsage(reg, "deepseek"), { status: "auth-unavailable" });
  const withKey = registry([provider("deepseek", { baseUrl: "https://api.deepseek.com" })], { deepseek: { apiKey: "k" } });
  for (const body of ["[1]", "x".repeat(70_000), "not json"]) {
    const fetchImpl = (async () => new Response(body)) as unknown as typeof fetch;
    assert.deepEqual(await queryUsage(withKey, "deepseek", fetchImpl), { status: "query-failed" });
  }
  const refused = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
  assert.deepEqual(await queryUsage(withKey, "deepseek", refused), { status: "query-failed" });
});
