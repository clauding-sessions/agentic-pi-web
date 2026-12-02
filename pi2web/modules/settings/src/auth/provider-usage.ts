// POST /api/provider-usage/query: a provider's quota or balance from its
// official endpoint (Pi Web's provider-usage, query formats after
// @narumitw/pi-usage). pi resolves the credential through the bridge, OAuth
// refresh included; the request goes only to the provider's own origin.
import type { BridgeLink } from "@pi2web/bridge";
import { isRecord } from "@pi2web/shared/is-record";
import { ENDPOINTS, bearerToken, isOfficialProviderUsageOrigin, normalizeProviderUsagePayload, type ProviderUsageId, type UsageReport } from "./usage-normalize.ts";

export type ProviderUsageResult =
  | { providerId: ProviderUsageId; status: "ready"; report: UsageReport }
  | { providerId: ProviderUsageId; status: "auth-unavailable" | "query-failed"; message: string };

const FAILED = "The provider usage query failed.";
const MAX_BODY_CHARS = 65_536;

interface ModelAuth {
  apiKey?: string;
  headers?: Record<string, string | null>;
  baseUrl?: string;
}

export async function queryProviderUsage(bridge: BridgeLink | undefined, providerId: ProviderUsageId, fetchImpl: typeof fetch): Promise<ProviderUsageResult> {
  if (!bridge?.open) return { providerId, status: "auth-unavailable", message: "Provider authentication is unavailable." };
  let resolved;
  try {
    resolved = await bridge.request("provider_auth", { provider: providerId });
  } catch {
    return { providerId, status: "auth-unavailable", message: "Provider authentication is unavailable." };
  }
  if (!isOfficialProviderUsageOrigin(providerId, resolved.baseUrl)) return { providerId, status: "query-failed", message: FAILED };
  if (!resolved.auth) return { providerId, status: "auth-unavailable", message: "Connect this provider before querying usage." };
  try {
    const payload = await fetchJson(providerId, resolved.auth, fetchImpl);
    return { providerId, status: "ready", report: normalizeProviderUsagePayload(providerId, payload, Date.now()) };
  } catch {
    return { providerId, status: "query-failed", message: FAILED };
  }
}

async function fetchJson(providerId: ProviderUsageId, auth: ModelAuth, fetchImpl: typeof fetch): Promise<Record<string, unknown>> {
  if (auth.baseUrl && !isOfficialProviderUsageOrigin(providerId, auth.baseUrl)) {
    throw new Error("A custom provider origin cannot be used for official usage queries.");
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(auth.headers ?? {})) {
    if (typeof value === "string") headers.set(name, value);
  }
  if (!headers.has("authorization") && auth.apiKey) headers.set("Authorization", `Bearer ${auth.apiKey}`);

  let endpoint = ENDPOINTS[providerId];
  if (providerId === "minimax" || providerId === "minimax-cn") {
    const token = bearerToken(headers.get("authorization")) ?? auth.apiKey;
    endpoint += token?.startsWith("sk-api-") ? "/account/query_balance" : "/v1/token_plan/remains";
  }
  const response = await fetchImpl(endpoint, { headers, redirect: "error", signal: AbortSignal.timeout(15_000) });
  const body = await response.text();
  if (body.length > MAX_BODY_CHARS) throw new Error("Usage response was too large.");
  if (!response.ok) throw new Error(`Usage endpoint returned ${response.status}.`);
  const parsed: unknown = JSON.parse(body);
  if (!isRecord(parsed)) throw new Error("Usage response was not an object.");
  return parsed;
}
