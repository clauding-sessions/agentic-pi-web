// `POST /api/provider-usage/query`: a provider's quota or balance (Pi Web's
// adapters, provider-usage-normalize.ts). pi resolves the provider's key and
// makes the request itself, through the bridge of the control process, only
// to the provider's official origin; the server sees the answer, not the key.
import { BridgeError, type ServerContext } from "@pi2web/server";
import { ENDPOINTS, normalizeProviderUsagePayload, type ProviderUsageId, type UsageReport } from "./provider-usage-normalize.ts";

export type ProviderUsageResult =
  | { providerId: ProviderUsageId; status: "ready"; report: UsageReport }
  | { providerId: ProviderUsageId; status: "auth-unavailable" | "query-failed"; message: string };

export async function queryProviderUsage(ctx: ServerContext, providerId: ProviderUsageId): Promise<ProviderUsageResult> {
  const failed = { providerId, status: "query-failed" as const, message: "The provider usage query failed." };
  try {
    const control = await ctx.processes.control();
    if (!control.bridge) return failed;
    const minimax = providerId === "minimax" || providerId === "minimax-cn";
    const payload = await control.bridge.request("provider_usage", { providerId, endpoint: ENDPOINTS[providerId], minimax }, { timeoutMs: 20_000 });
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return failed;
    return { providerId, status: "ready", report: normalizeProviderUsagePayload(providerId, payload as Record<string, unknown>, Date.now()) };
  } catch (error) {
    if (error instanceof BridgeError && error.message === "auth-missing") return { providerId, status: "auth-unavailable", message: "Connect this provider before querying usage." };
    if (error instanceof BridgeError && error.message === "auth-unavailable") return { providerId, status: "auth-unavailable", message: "Provider authentication is unavailable." };
    return failed;
  }
}
