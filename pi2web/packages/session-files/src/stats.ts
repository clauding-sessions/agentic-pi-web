// A session's totals over every entry, as pi's getSessionStats() counts them:
// usage on replies and tool results, and on compaction, branch summary and
// `usage` entries (cache warming is billed but never in the context). The
// summarized history stays in the file, so the totals only grow. Ported from
// Pi Web's lib/session-stats.ts.
import type { SessionEntry } from "./files.ts";
import { SIDE_META_TYPE } from "./scan-rules.ts";

export interface SessionFileStats {
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

function addUsage(stats: SessionFileStats, usage: unknown): void {
  if (!isRecord(usage)) return;
  stats.tokens.input += num(usage.input);
  stats.tokens.output += num(usage.output);
  stats.tokens.cacheRead += num(usage.cacheRead);
  stats.tokens.cacheWrite += num(usage.cacheWrite);
  stats.cost += isRecord(usage.cost) ? num(usage.cost.total) : 0;
}

export function computeSessionStats(entries: readonly SessionEntry[]): SessionFileStats {
  const stats: SessionFileStats = {
    userMessages: 0,
    assistantMessages: 0,
    toolCalls: 0,
    toolResults: 0,
    totalMessages: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
  };
  for (const entry of entries) {
    if (entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "usage") {
      addUsage(stats, entry.usage);
      continue;
    }
    const message = entry.message;
    if (entry.type !== "message" || !message) continue;
    // Every message counts, the transcript's system messages too, as in pi.
    stats.totalMessages += 1;
    if (message.role === "user") stats.userMessages += 1;
    else if (message.role === "toolResult") {
      stats.toolResults += 1;
      addUsage(stats, message.usage);
    } else if (message.role === "assistant") {
      stats.assistantMessages += 1;
      if (Array.isArray(message.content)) stats.toolCalls += (message.content as unknown[]).filter((c) => isRecord(c) && c.type === "toolCall").length;
      addUsage(stats, message.usage);
    }
  }
  const t = stats.tokens;
  t.total = t.input + t.output + t.cacheRead + t.cacheWrite;
  return stats;
}

/** A side chat's own entries: what it inherited from its parent is counted there, not twice. */
export function sideOwnEntries(entries: readonly SessionEntry[]): readonly SessionEntry[] {
  const meta = entries.find((e) => e.type === "custom" && e.customType === SIDE_META_TYPE);
  const data = meta?.data;
  const createdAt = isRecord(data) && data.version === 1 && typeof data.createdAt === "string" ? data.createdAt : undefined;
  return createdAt ? entries.filter((e) => (e.timestamp ?? "") > createdAt) : entries;
}
