// A delegated run's model usage, recorded in the session that delegated it
// with pi's `appendUsage` (T12.5/9): a subagent's run in its parent, a remote
// PC's task in the session whose `remote_task` started it. pi's session totals
// and footer count it; the model never reads it. `note` names the run.
import { BridgeError } from "./channel.ts";
import type { ExtensionApi } from "./pi-api.ts";
import type { UsageRecord } from "@pi2web/shared/run-usage";

/** pi's `kind` for each source of delegated usage. */
export const DELEGATED_USAGE_KINDS: readonly string[] = ["subagent", "remote-task"];
const MAX_USAGE_RECORDS = 50;
const numbers = (value: unknown, keys: readonly string[]) =>
  typeof value === "object" && value !== null && keys.every((key) => { const n = (value as Record<string, unknown>)[key]; return typeof n === "number" && Number.isFinite(n) && n >= 0; });

/** `{ kind, records, note }` from the server, appended only in this shape. */
export function appendDelegatedUsage(pi: ExtensionApi, params: unknown): Record<string, never> {
  const p = params as { kind?: unknown; records?: unknown; note?: unknown } | undefined;
  const records = Array.isArray(p?.records) ? (p.records as Partial<UsageRecord>[]) : undefined;
  const valid = typeof p?.kind === "string" && DELEGATED_USAGE_KINDS.includes(p.kind) && records !== undefined && records.length <= MAX_USAGE_RECORDS && typeof p.note === "string" && p.note.length <= 500 &&
    records.every((r) => typeof r?.provider === "string" && r.provider.length > 0 && r.provider.length <= 200 && typeof r.model === "string" && r.model.length > 0 && r.model.length <= 300 &&
      numbers(r.usage, ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) && numbers(r.usage?.cost, ["input", "output", "cacheRead", "cacheWrite", "total"]));
  if (!valid) throw new BridgeError("bad_request", "Invalid delegated usage.");
  for (const record of records as UsageRecord[]) pi.appendUsage({ kind: p.kind as string, provider: record.provider, model: record.model, usage: record.usage, note: p.note as string });
  return {};
}
