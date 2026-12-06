// What the server's provider settings (T6.2) need from pi's model registry:
// the providers with their login methods and auth status, and a provider's
// usage numbers. The usage request runs here, inside pi, so the credential
// never leaves pi; the server gets the provider's JSON answer only.
import type { ModelRegistryView } from "./pi-api.ts";
import type { ProviderInfo, UsageAnswer } from "./protocol.ts";

/** The usage endpoints, fixed: the bridge asks nothing else, and only where the provider is the official one. */
const USAGE_ENDPOINTS: Readonly<Record<string, string>> = {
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

/**
 * pi's registry has no list of providers: those with models of any type, those extensions registered, and
 * `known` (every provider of pi's runtime, pi-runtime.ts), so one whose catalog is empty before a login is listed too.
 */
export function listProviders(registry: ModelRegistryView, known: readonly string[] = []): ProviderInfo[] {
  const counts = new Map<string, number>();
  for (const model of registry.getAll()) counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1);
  const ids = new Set(counts.keys());
  for (const type of ["classifier", "image"]) {
    try {
      for (const model of registry.getModelsOfType(type)) ids.add(model.provider);
    } catch {
      // a type this pi does not know
    }
  }
  for (const id of registry.getRegisteredProviderIds()) ids.add(id);
  for (const id of known) ids.add(id);
  const out: ProviderInfo[] = [];
  for (const id of [...ids].sort()) {
    const provider = registry.getProvider(id);
    if (!provider) continue;
    const status = registry.getProviderAuthStatus(id);
    out.push({
      id: provider.id,
      name: provider.name,
      hasApiKeyLogin: Boolean(provider.auth.apiKey?.login),
      hasOAuth: Boolean(provider.auth.oauth),
      ...(provider.auth.oauth?.name ? { oauthName: provider.auth.oauth.name } : {}),
      status: { configured: status.configured === true, ...(typeof status.source === "string" ? { source: status.source } : {}) },
      modelCount: counts.get(id) ?? 0,
    });
  }
  return out;
}

export function isOfficialUsageOrigin(providerId: string, baseUrl: string | undefined): boolean {
  const endpoint = USAGE_ENDPOINTS[providerId];
  if (!endpoint || !baseUrl) return false;
  try {
    return new URL(baseUrl).origin === new URL(endpoint).origin;
  } catch {
    return false;
  }
}

/** The provider's usage JSON, asked with pi's resolved credential; never another host, no redirects, small answers only. */
export async function queryUsage(registry: ModelRegistryView, providerId: string, fetchImpl: typeof fetch = fetch): Promise<UsageAnswer> {
  const provider = Object.hasOwn(USAGE_ENDPOINTS, providerId) ? registry.getProvider(providerId) : undefined;
  // Catalog providers such as opencode-go carry their base URL per model.
  const baseUrl = provider?.baseUrl ?? provider?.getModels()[0]?.baseUrl;
  if (!provider || !isOfficialUsageOrigin(providerId, baseUrl)) return { status: "query-failed" };
  let auth: Awaited<ReturnType<ModelRegistryView["getProviderAuth"]>>;
  try {
    auth = await registry.getProviderAuth(providerId);
  } catch {
    return { status: "auth-unavailable" };
  }
  if (!auth) return { status: "auth-unavailable" };
  if (auth.auth.baseUrl && !isOfficialUsageOrigin(providerId, auth.auth.baseUrl)) return { status: "query-failed" };
  try {
    return { status: "ready", payload: await fetchUsage(providerId, auth.auth, fetchImpl) };
  } catch {
    return { status: "query-failed" };
  }
}

async function fetchUsage(providerId: string, auth: { apiKey?: string; headers?: Record<string, string | null> }, fetchImpl: typeof fetch): Promise<Record<string, unknown>> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(auth.headers ?? {})) if (typeof value === "string") headers.set(name, value);
  if (!headers.has("authorization") && auth.apiKey) headers.set("Authorization", `Bearer ${auth.apiKey}`);
  let endpoint = USAGE_ENDPOINTS[providerId] ?? "";
  if (providerId === "minimax" || providerId === "minimax-cn") {
    const token = /^Bearer\s+(.+)$/i.exec(headers.get("authorization") ?? "")?.[1] ?? auth.apiKey;
    endpoint += token?.startsWith("sk-api-") ? "/account/query_balance" : "/v1/token_plan/remains";
  }
  const response = await fetchImpl(endpoint, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) });
  const body = await response.text();
  if (body.length > MAX_USAGE_BYTES || !response.ok) throw new Error("no usage");
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("no usage");
  return parsed as Record<string, unknown>;
}
