import assert from "node:assert/strict";
import { test } from "node:test";
import { authProviders, isOfficialUsageOrigin, providerUsage, type BridgeModelRegistry } from "./providers.ts";

interface FakeProvider {
  name: string;
  baseUrl?: string;
  apiKey?: boolean;
  oauth?: string;
  models?: { baseUrl?: string }[];
  status?: { configured: boolean; source?: string };
  oauthStored?: boolean;
}

function registry(providers: Record<string, FakeProvider>, options: { registered?: string[]; auth?: Record<string, { apiKey?: string; headers?: Record<string, string>; baseUrl?: string }> } = {}): BridgeModelRegistry {
  const models = Object.entries(providers).flatMap(([id, p]) => (p.models ?? []).map((m) => ({ provider: id, ...m })));
  return {
    getAll: () => models,
    getModelsOfType: (type) => {
      if (type === "image") throw new Error("unknown type");
      return type === "classifier" && providers.classy ? [{ provider: "classy" }] : [];
    },
    getRegisteredProviderIds: () => options.registered ?? [],
    getProvider: (id) => {
      const p = providers[id];
      if (!p) return undefined;
      return {
        name: p.name,
        ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
        auth: { ...(p.apiKey ? { apiKey: { login: () => {} } } : {}), ...(p.oauth ? { oauth: { name: p.oauth } } : {}) },
        getModels: () => models.filter((m) => m.provider === id),
      };
    },
    getProviderAuthStatus: (id) => providers[id]?.status ?? { configured: false },
    isUsingOAuth: (model) => providers[model.provider]?.oauthStored === true,
    getProviderAuth: async (id) => {
      const auth = options.auth?.[id];
      return auth && { auth };
    },
  };
}

test("every provider with models, of any type, and those extensions registered, with pi's auth facts", () => {
  const list = authProviders(registry({
    anthropic: { name: "Anthropic", apiKey: true, oauth: "Anthropic (Claude Pro/Max)", models: [{}, {}], status: { configured: true, source: "stored" }, oauthStored: true },
    openai: { name: "OpenAI", apiKey: true, models: [{}], status: { configured: false, source: "stored" } },
    classy: { name: "Classy", apiKey: true },
    "llama.cpp": { name: "llama.cpp", apiKey: true },
    hidden: { name: "No models, not registered", apiKey: true },
  }, { registered: ["llama.cpp", "gone"] }));
  assert.deepEqual(list, [
    { id: "anthropic", name: "Anthropic", apiKeyLogin: true, oauthName: "Anthropic (Claude Pro/Max)", status: { configured: true, source: "stored" }, credentialType: "oauth", modelCount: 2, extension: false },
    { id: "classy", name: "Classy", apiKeyLogin: true, status: { configured: false }, modelCount: 0, extension: false },
    { id: "llama.cpp", name: "llama.cpp", apiKeyLogin: true, status: { configured: false }, modelCount: 0, extension: true },
    { id: "openai", name: "OpenAI", apiKeyLogin: true, status: { configured: false, source: "stored" }, credentialType: "api_key", modelCount: 1, extension: false },
  ]);
});

test("a usage endpoint is asked only for the provider's own origin, with pi's credential", async () => {
  const providers = {
    deepseek: { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
    "opencode-go": { name: "OpenCode Go", models: [{ baseUrl: "https://opencode.ai/zen/go/v1" }] },
    minimax: { name: "MiniMax", baseUrl: "https://api.minimax.io/v1" },
    moonshotai: { name: "Moonshot", baseUrl: "https://proxy.example.com/v1" },
    openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  };
  const reg = registry(providers, { auth: { deepseek: { apiKey: "sk-d" }, "opencode-go": { headers: { Authorization: "Bearer oc" } }, minimax: { apiKey: "sk-api-1" }, moonshotai: { apiKey: "k" } } });
  const asked: { url: string; auth: string | null }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
    assert.equal(init?.redirect, "error");
    return new Response(JSON.stringify({ balance: 1 }));
  }) as typeof fetch;
  assert.deepEqual(await providerUsage(reg, "deepseek", fetchImpl), { status: "ready", payload: { balance: 1 } });
  assert.deepEqual(await providerUsage(reg, "opencode-go", fetchImpl), { status: "ready", payload: { balance: 1 } });
  assert.deepEqual(await providerUsage(reg, "minimax", fetchImpl), { status: "ready", payload: { balance: 1 } });
  assert.deepEqual(asked, [
    { url: "https://api.deepseek.com/user/balance", auth: "Bearer sk-d" },
    { url: "https://opencode.ai/zen/go/v1/usage", auth: "Bearer oc" },
    { url: "https://api.minimax.io/account/query_balance", auth: "Bearer sk-api-1" },
  ]);
  assert.deepEqual(await providerUsage(reg, "moonshotai", fetchImpl), { status: "query-failed" }, "a custom origin gets no credential");
  assert.deepEqual(await providerUsage(reg, "openrouter", fetchImpl), { status: "auth-unavailable" });
  assert.deepEqual(await providerUsage(reg, "unknown", fetchImpl), { status: "query-failed" });
  assert.equal(asked.length, 3);
});

test("a failing, oversized or non-object answer is a failed query", async () => {
  const reg = registry({ deepseek: { name: "DeepSeek", baseUrl: "https://api.deepseek.com" } }, { auth: { deepseek: { apiKey: "k" } } });
  for (const response of [new Response("{}", { status: 401 }), new Response("x".repeat(70_000)), new Response("[1]"), new Response("not json")]) {
    assert.deepEqual(await providerUsage(reg, "deepseek", (async () => response) as unknown as typeof fetch), { status: "query-failed" });
  }
  const credentialError = { ...reg, getProviderAuth: () => Promise.reject(new Error("locked")) };
  assert.deepEqual(await providerUsage(credentialError, "deepseek"), { status: "auth-unavailable" });
});

test("isOfficialUsageOrigin compares origins and knows only the usage providers", () => {
  assert.equal(isOfficialUsageOrigin("deepseek", "https://api.deepseek.com/anything"), true);
  assert.equal(isOfficialUsageOrigin("deepseek", "http://api.deepseek.com"), false);
  assert.equal(isOfficialUsageOrigin("toString", "https://x"), false);
  assert.equal(isOfficialUsageOrigin("deepseek", undefined), false);
});
