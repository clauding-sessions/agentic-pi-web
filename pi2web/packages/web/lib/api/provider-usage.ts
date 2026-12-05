// A provider's usage quotas (POST /api/provider-usage/query), shown under the
// provider in Settings › Models.
import { jsonRequest, readOkJson } from "./http";

export type UsageBucket = {
  id: string;
  label: string;
  groupLabel?: string;
  used?: number;
  remaining?: number;
  limit?: number;
  unit: "percent" | "currency" | "count";
  currency?: string;
  windowMinutes?: number;
  resetsAt?: number;
  period?: string;
};

export type UsageMetric = { id: string; label: string; value: number | string; unit?: string; currency?: string };

export type UsageReport = { capturedAt: number; buckets: UsageBucket[]; metrics: UsageMetric[]; notes?: string[] };

export type UsageResponse = { providerId: string; status: "ready" | "auth-unavailable" | "query-failed"; report?: UsageReport; message?: string };

/** Asks the provider now; a provider that could not be asked answers `status` with a `message`. */
export async function queryProviderUsage(providerId: string): Promise<UsageResponse> {
  return readOkJson<UsageResponse>(await fetch("/api/provider-usage/query", jsonRequest("POST", { providerId })));
}
