// A delegated run's model usage, summed per provider and model (pi's own
// per-model key, the served model before the requested one), so the caller
// records it in its own session with pi's `appendUsage` (T12.5/9): a
// subagent's run (its entries, read in its bridge) and a remote PC's task
// (the assistant messages its stream sent).

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
}

/** One model's usage in a run (pi's `UsageRecord` without `kind` and `note`). */
export interface UsageRecord {
  provider: string;
  model: string;
  usage: UsageTotals;
}

interface UsageLike {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  totalTokens?: unknown;
  cost?: { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; total?: unknown };
}

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

/** The assistant messages' usage, one record per provider and model; other messages count nothing. */
export function runUsage(messages: readonly unknown[]): UsageRecord[] {
  const totals = new Map<string, UsageRecord>();
  for (const message of messages as readonly ({ role?: unknown; provider?: unknown; model?: unknown; responseModel?: unknown; usage?: UsageLike } | undefined)[]) {
    if (message?.role !== "assistant" || typeof message.provider !== "string" || !message.usage) continue;
    const model = typeof message.responseModel === "string" ? message.responseModel : typeof message.model === "string" ? message.model : "";
    if (!model) continue;
    const key = `${message.provider}/${model}`;
    const sum = totals.get(key) ?? { provider: message.provider, model, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const u = message.usage;
    sum.usage.input += num(u.input);
    sum.usage.output += num(u.output);
    sum.usage.cacheRead += num(u.cacheRead);
    sum.usage.cacheWrite += num(u.cacheWrite);
    sum.usage.totalTokens += num(u.totalTokens);
    sum.usage.cost.input += num(u.cost?.input);
    sum.usage.cost.output += num(u.cost?.output);
    sum.usage.cost.cacheRead += num(u.cost?.cacheRead);
    sum.usage.cost.cacheWrite += num(u.cost?.cacheWrite);
    sum.usage.cost.total += num(u.cost?.total);
    totals.set(key, sum);
  }
  return [...totals.values()];
}
