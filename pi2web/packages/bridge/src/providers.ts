// Provider questions the bridge answers from pi's model registry (T6.2): the
// list Settings › Models shows, and a provider's usage, fetched here with
// pi's own credentials so they never leave the pi process.
import type { AuthProviderInfo, ProviderUsageAnswer } from "./protocol.ts";

interface ProviderModel {
  provider: string;
  baseUrl?: string;
}

interface RegistryProvider {
  name: string;
  baseUrl?: string;
  auth: { apiKey?: { login?: unknown }; oauth?: { name?: string } };
  getModels(): readonly ProviderModel[];
}

/** The part of pi's ModelRegistry (`ctx.modelRegistry`) the bridge uses. */
export interface BridgeModelRegistry {
  getAll(): readonly ProviderModel[];
  getModelsOfType(type: string): readonly ProviderModel[];
  getRegisteredProviderIds(): readonly string[];
  getProvider(id: string): RegistryProvider | undefined;
  getProviderAuthStatus(id: string): { configured: boolean; source?: string };
  isUsingOAuth(model: ProviderModel): boolean;
  getProviderAuth(id: string): Promise<{ auth: { apiKey?: string; headers?: Record<string, string | null | undefined>; baseUrl?: string } } | undefined>;
}

// The registry has no list of providers: every model's provider, of each
// model type, plus those extensions registered (some have no models yet).
const MODEL_TYPES = ["chat", "image", "classifier"];

export function authProviders(registry: BridgeModelRegistry): AuthProviderInfo[] {
  const modelCounts = new Map<string, number>();
  const firstModel = new Map<string, ProviderModel>();
  for (const model of registry.getAll()) {
    modelCounts.set(model.provider, (modelCounts.get(model.provider) ?? 0) + 1);
    if (!firstModel.has(model.provider)) firstModel.set(model.provider, model);
  }
  const ids = new Set(modelCounts.keys());
  for (const type of MODEL_TYPES) {
    try {
      for (const model of registry.getModelsOfType(type)) ids.add(model.provider);
    } catch {
      // A model type this pi does not know.
    }
  }
  const registered = new Set(registry.getRegisteredProviderIds());
  for (const id of registered) ids.add(id);
  const out: AuthProviderInfo[] = [];
  for (const id of [...ids].sort()) {
    const provider = registry.getProvider(id);
    if (!provider) continue;
    const status = registry.getProviderAuthStatus(id);
    // pi answers for the model's provider; one without models is asked by its id alone.
    const usesOAuth = () => registry.isUsingOAuth(firstModel.get(id) ?? { provider: id });
    const credentialType = status.source === "stored" ? (usesOAuth() ? "oauth" : "api_key") : undefined;
    out.push({
      id,
      name: provider.name,
      apiKeyLogin: provider.auth.apiKey?.login !== undefined,
      ...(provider.auth.oauth ? { oauthName: provider.auth.oauth.name ?? provider.name } : {}),
      status: { configured: status.configured, ...(status.source ? { source: status.source } : {}) },
      ...(credentialType ? { credentialType } : {}),
      modelCount: modelCounts.get(id) ?? 0,
      extension: registered.has(id),
    });
  }
  return out;
}

// Query formats follow @narumitw/pi-usage (MIT, Copyright (c) 2026 narumiruna),
// as in Pi Web's lib/provider-usage.ts; the endpoints are fixed here, so a
// credential goes only to its provider's own usage address.
export const USAGE_ENDPOINTS: Readonly<Record<string, string>> = {
  "openai-codex": "https://chatgpt.com/backend-api/wham/usage",
  deepseek: "https://api.deepseek.com/user/balance",
  openrouter: "https://openrouter.ai/api/v1/key",
  moonshotai: "https://api.moonshot.ai/v1/users/me/balance",
  "moonshotai-cn": "https://api.moonshot.cn/v1/users/me/balance",
  minimax: "https://api.minimax.io",
  "minimax-cn": "https://api.minimaxi.com",
  "vercel-ai-gateway": "https://ai-gateway.vercel.sh/v1/credits",
  "opencode-go": "https://opencode.ai/zen/go/v1/usage",
  "kimi-coding": "https://api.kimi.com/coding/v1/usages",
};

const MAX_USAGE_BYTES = 65_536;

export function isOfficialUsageOrigin(providerId: string, baseUrl: string | undefined): boolean {
  const endpoint = Object.hasOwn(USAGE_ENDPOINTS, providerId) ? USAGE_ENDPOINTS[providerId] : undefined;
  if (!endpoint || !baseUrl || !URL.canParse(baseUrl)) return false;
  return new URL(baseUrl).origin === new URL(endpoint).origin;
}

const bearer = (value: string | null): string | undefined => /^Bearer\s+(.+)$/i.exec(value ?? "")?.[1];

export async function providerUsage(registry: BridgeModelRegistry, providerId: string, fetchImpl: typeof fetch = fetch): Promise<ProviderUsageAnswer> {
  const provider = registry.getProvider(providerId);
  // Catalog providers such as opencode-go carry their base URL per model.
  const baseUrl = provider?.baseUrl ?? provider?.getModels()[0]?.baseUrl;
  if (!provider || !isOfficialUsageOrigin(providerId, baseUrl)) return { status: "query-failed" };
  let resolved;
  try {
    resolved = await registry.getProviderAuth(providerId);
  } catch {
    return { status: "auth-unavailable" };
  }
  if (!resolved) return { status: "auth-unavailable" };
  const { auth } = resolved;
  if (auth.baseUrl && !isOfficialUsageOrigin(providerId, auth.baseUrl)) return { status: "query-failed" };
  const headers = new Headers();
  for (const [name, value] of Object.entries(auth.headers ?? {})) if (typeof value === "string") headers.set(name, value);
  if (!headers.has("authorization") && auth.apiKey) headers.set("Authorization", `Bearer ${auth.apiKey}`);
  let endpoint = USAGE_ENDPOINTS[providerId] ?? "";
  if (providerId === "minimax" || providerId === "minimax-cn") {
    const token = bearer(headers.get("authorization")) ?? auth.apiKey;
    endpoint += token?.startsWith("sk-api-") ? "/account/query_balance" : "/v1/token_plan/remains";
  }
  try {
    const response = await fetchImpl(endpoint, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) });
    const body = await response.text();
    if (!response.ok || body.length > MAX_USAGE_BYTES) return { status: "query-failed" };
    const payload: unknown = JSON.parse(body);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return { status: "query-failed" };
    return { status: "ready", payload: payload as Record<string, unknown> };
  } catch {
    return { status: "query-failed" };
  }
}
