// Providers and their sign-in, answered from pi's own model registry
// (ctx.modelRegistry), and the one provider request Pi2Web needs credentials
// for: the usage quota. That request runs here, in pi, so the resolved key
// never leaves pi; the server gets the provider's answer only. Extension
// side: Node built-ins only.

export interface Registry {
  getModelsOfType(type: "chat" | "image" | "classifier"): readonly { provider: string }[];
  getRegisteredProviderIds(): readonly string[];
  getProvider(id: string): RegistryProvider | undefined;
  getProviderAuthStatus(id: string): { configured: boolean; source?: string };
  getProviderAuth(id: string): Promise<{ auth: { apiKey?: string; headers?: Record<string, string | null>; baseUrl?: string } } | undefined>;
}

interface RegistryProvider {
  id: string;
  name: string;
  baseUrl?: string;
  auth: { apiKey?: { login?: unknown }; oauth?: { name?: string } };
  getModels(): readonly { baseUrl?: string }[];
}

export interface ProviderInfo {
  id: string;
  name: string;
  hasApiKeyLogin: boolean;
  hasOAuth: boolean;
  oauthName?: string;
  status: { configured: boolean; source?: string };
  modelCount: number;
}

const MAX_USAGE_BYTES = 65_536;

/**
 * Every provider pi composed that the registry can name: those with models of
 * any type, those extensions registered, and the ids the server adds (pi's
 * login list and stored credentials), since a dynamic catalog stays empty
 * until its first sign-in.
 */
export function listProviders(registry: Registry, extraIds: readonly string[]): ProviderInfo[] {
  const ids = new Set<string>();
  for (const type of ["chat", "image", "classifier"] as const) {
    for (const model of registry.getModelsOfType(type)) ids.add(model.provider);
  }
  for (const id of registry.getRegisteredProviderIds()) ids.add(id);
  for (const id of extraIds) ids.add(id);
  const providers: ProviderInfo[] = [];
  for (const id of ids) {
    const provider = registry.getProvider(id);
    if (!provider) continue;
    const oauthName = provider.auth.oauth?.name;
    providers.push({
      id: provider.id,
      name: provider.name,
      hasApiKeyLogin: Boolean(provider.auth.apiKey?.login),
      hasOAuth: Boolean(provider.auth.oauth),
      ...(oauthName ? { oauthName } : {}),
      status: statusOf(registry, id),
      modelCount: safeModels(provider).length,
    });
  }
  return providers;
}

function statusOf(registry: Registry, id: string): { configured: boolean; source?: string } {
  try {
    const { configured, source } = registry.getProviderAuthStatus(id);
    return { configured, ...(source ? { source } : {}) };
  } catch {
    return { configured: false };
  }
}

function safeModels(provider: RegistryProvider): readonly { baseUrl?: string }[] {
  try {
    return provider.getModels();
  } catch {
    return [];
  }
}

export interface UsageQuery {
  providerId: string;
  url: string;
  /** MiniMax: another endpoint for a key with this prefix. */
  keyPrefixUrl?: { prefix: string; url: string };
}

export type UsageAnswer = { status: "ready"; payload: Record<string, unknown> } | { status: "auth-unavailable" | "not-connected" | "query-failed" };

const origin = (url: string | undefined): string | undefined => (url && URL.canParse(url) ? new URL(url).origin : undefined);

/** Asks the provider for its usage with pi's credential; only on the provider's own origin, no redirects. */
export async function queryUsage(registry: Registry, query: UsageQuery): Promise<UsageAnswer> {
  const provider = registry.getProvider(query.providerId);
  const providerOrigin = origin(provider?.baseUrl ?? (provider ? safeModels(provider)[0]?.baseUrl : undefined));
  const urls = [query.url, ...(query.keyPrefixUrl ? [query.keyPrefixUrl.url] : [])];
  if (!providerOrigin || urls.some((url) => origin(url) !== providerOrigin || !url.startsWith("https://"))) return { status: "query-failed" };
  let resolved;
  try {
    resolved = await registry.getProviderAuth(query.providerId);
  } catch {
    return { status: "auth-unavailable" };
  }
  if (!resolved) return { status: "not-connected" };
  const { auth } = resolved;
  if (auth.baseUrl && origin(auth.baseUrl) !== providerOrigin) return { status: "query-failed" };
  const headers = new Headers();
  for (const [name, value] of Object.entries(auth.headers ?? {})) if (typeof value === "string") headers.set(name, value);
  if (!headers.has("authorization") && auth.apiKey) headers.set("Authorization", `Bearer ${auth.apiKey}`);
  const token = /^Bearer\s+(.+)$/i.exec(headers.get("authorization") ?? "")?.[1] ?? auth.apiKey;
  const url = query.keyPrefixUrl && token?.startsWith(query.keyPrefixUrl.prefix) ? query.keyPrefixUrl.url : query.url;
  try {
    const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) });
    const body = await response.text();
    if (!response.ok || body.length > MAX_USAGE_BYTES) return { status: "query-failed" };
    const payload: unknown = JSON.parse(body);
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return { status: "query-failed" };
    return { status: "ready", payload: payload as Record<string, unknown> };
  } catch {
    return { status: "query-failed" };
  }
}
