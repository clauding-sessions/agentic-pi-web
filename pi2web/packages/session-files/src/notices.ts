// The notices pi's TUI shows under its `notices.*` settings (#1265), derived
// from session entries so a reload, a reconnect or an older page shows the
// same ones (Pi Web's lib/transcript-notices-server.ts). Cache misses are
// never persisted; pi's TUI re-derives them too: `scanCacheMisses()` ports
// pi's `core/cache-stats.js`. `NoticeTracker` keeps the same state for a
// running session, so an assistant `message_end` gets its notices as it
// streams, before pi has written the entry.
import { isRecord } from "@pi2web/shared/is-record";
import { NOTICE_SETTING_OF_KIND, withTranscriptNotices, type NoticeSettings, type TranscriptNotice } from "@pi2web/shared/transcript-notices";
import type { SessionEntry } from "./files.ts";

const CACHE_TTL_MS = 5 * 60 * 1000;
const NOISE_FLOOR_TOKENS = 1024;
const NOTICE_MIN_TOKENS = 20_000;
const NOTICE_MIN_COST = 0.1;

interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: Record<string, unknown> & { input?: number; cacheRead?: number; cacheWrite?: number; total?: number };
}
interface UsageMessage {
  role: "assistant";
  provider: string;
  model: string;
  timestamp: number;
  usage: Usage;
  stopReason?: string;
  diagnostics?: unknown;
}
interface PreviousRequest {
  promptTokens: number;
  modelKey: string;
  timestamp: number;
  reportedCache: boolean;
}
interface CacheMiss {
  missedTokens: number;
  missedCost: number;
  idleMs: number;
  modelChanged: boolean;
}
type CacheReadPrices = Map<string, number>;

const num = (v: unknown) => (typeof v === "number" ? v : 0);
const isUsage = (value: unknown): value is Usage =>
  isRecord(value) && typeof value.input === "number" && typeof value.output === "number" && typeof value.cacheRead === "number" && typeof value.cacheWrite === "number" && isRecord(value.cost);

function usageMessage(message: unknown): UsageMessage | undefined {
  return isRecord(message) && message.role === "assistant" && isUsage(message.usage) ? (message as unknown as UsageMessage) : undefined;
}
const assistantOf = (entry: SessionEntry) => (entry.type === "message" ? usageMessage(entry.message) : undefined);

function detectMiss(prev: PreviousRequest | undefined, message: UsageMessage, prices: CacheReadPrices): CacheMiss | undefined {
  const usage = message.usage;
  const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  // A zero-cache turn counts only once cache activity was reported: on providers that never report caching it means nothing.
  if (!prev || promptTokens <= 0 || (usage.cacheRead + usage.cacheWrite === 0 && !prev.reportedCache)) return undefined;
  const missedTokens = Math.min(prev.promptTokens, promptTokens) - usage.cacheRead;
  if (missedTokens <= NOISE_FLOOR_TOKENS) return undefined;
  const paidTokens = usage.input + usage.cacheWrite;
  const paidPerToken = paidTokens > 0 ? (num(usage.cost.input) + num(usage.cost.cacheWrite)) / paidTokens : 0;
  const readPerToken = usage.cacheRead > 0 ? num(usage.cost.cacheRead) / usage.cacheRead : (prices.get(`${message.provider}/${message.model}`) ?? 0) / 1_000_000;
  return { missedTokens, missedCost: missedTokens * Math.max(0, paidPerToken - readPerToken), idleMs: Math.max(0, message.timestamp - prev.timestamp), modelChanged: `${message.provider}/${message.model}` !== prev.modelKey };
}

function asPrevious(message: UsageMessage, reportedCache: boolean): PreviousRequest | undefined {
  const u = message.usage;
  const promptTokens = u.input + u.cacheRead + u.cacheWrite;
  return promptTokens > 0 ? { promptTokens, modelKey: `${message.provider}/${message.model}`, timestamp: message.timestamp, reportedCache: reportedCache || u.cacheRead + u.cacheWrite > 0 } : undefined;
}

/** What the session paid per million cache-read tokens, by model: a total miss is priced from it. */
function notePrice(prices: CacheReadPrices, message: UsageMessage): void {
  if (message.usage.cacheRead > 0 && typeof message.usage.cost.cacheRead === "number") prices.set(`${message.provider}/${message.model}`, (message.usage.cost.cacheRead / message.usage.cacheRead) * 1_000_000);
}

/** One entry's effect on the scan: compaction and branch summaries reset it, cache warming primes it. */
function stepScan(prev: PreviousRequest | undefined, entry: SessionEntry): PreviousRequest | undefined {
  if (entry.type === "compaction" || entry.type === "branch_summary") return undefined;
  if (entry.type === "usage" && entry.kind === "cache_warm" && isUsage(entry.usage)) {
    const u = entry.usage;
    const promptTokens = u.input + u.cacheRead + u.cacheWrite;
    return promptTokens > 0 ? { promptTokens, modelKey: `${String(entry.provider)}/${String(entry.model)}`, timestamp: Date.parse(String(entry.timestamp)), reportedCache: true } : prev;
  }
  return prev;
}

function cacheMissNotice(miss: CacheMiss): TranscriptNotice | undefined {
  if (miss.missedTokens < NOTICE_MIN_TOKENS && miss.missedCost < NOTICE_MIN_COST) return undefined;
  return { kind: "cache_miss", missedTokens: miss.missedTokens, missedCost: miss.missedCost, ...(miss.modelChanged ? { modelChanged: true } : miss.idleMs >= CACHE_TTL_MS ? { idleMinutes: Math.round(miss.idleMs / 60_000) } : {}) };
}

type Dropped = { provider: "anthropic" | "openai"; count: number; reasons: string[] };
const DROP_DIAGNOSTICS = new Map<string, { provider: Dropped["provider"]; droppedType: string }>([
  ["anthropic_input_transformations", { provider: "anthropic", droppedType: "thinking_dropped" }],
  ["openai_input_transformations", { provider: "openai", droppedType: "reasoning" }],
]);

/** The reasoning a provider withheld from the request that produced `message`: the first diagnostic that lists any. */
export function getDroppedReasoning(message: unknown): Dropped | undefined {
  if (!isRecord(message) || !Array.isArray(message.diagnostics)) return undefined;
  for (const diagnostic of message.diagnostics) {
    const kind = isRecord(diagnostic) && typeof diagnostic.type === "string" ? DROP_DIAGNOSTICS.get(diagnostic.type) : undefined;
    const transformations = kind && isRecord(diagnostic.details) ? diagnostic.details.transformations : undefined;
    if (!kind || !Array.isArray(transformations)) continue;
    const dropped = transformations.filter((t): t is Record<string, unknown> => isRecord(t) && t.type === kind.droppedType);
    if (dropped.length === 0) continue;
    return { provider: kind.provider, count: dropped.length, reasons: [...new Set(dropped.flatMap((t) => (typeof t.reason === "string" ? [t.reason] : [])))] };
  }
  return undefined;
}

/** A replayed block is reported again on every later request: shown only when it grew or the provider changed. */
function droppedNotice(dropped: Dropped, previous: Dropped | undefined): TranscriptNotice | undefined {
  if (previous?.provider === dropped.provider && dropped.count <= previous.count) return undefined;
  return { kind: "reasoning_dropped", provider: dropped.provider, count: dropped.count, ...(dropped.reasons.length > 0 ? { reasons: dropped.reasons } : {}) };
}

const summaryNotice = (source: "compaction" | "branch_summary", usage: unknown): TranscriptNotice | undefined =>
  isUsage(usage) ? { kind: "summary_cost", source, tokens: usage.input + usage.output + usage.cacheRead + usage.cacheWrite, cost: num(usage.cost.total) } : undefined;

/** An entry the chat shows as a message of its own, which notices can follow. */
function rendersStandalone(entry: SessionEntry): boolean {
  if (entry.type === "message") return entry.message?.role !== "toolResult" && entry.message?.role !== "system";
  if (entry.type === "compaction") return true;
  if (entry.type === "branch_summary") return Boolean(entry.summary);
  return entry.type === "custom_message" && entry.display === true;
}

/** Every notice of a session by the id of the entry whose chat message it follows. */
export function collectTranscriptNotices(entries: readonly SessionEntry[], options: { leafId?: string | null } = {}): Map<string, TranscriptNotice[]> {
  const notices = new Map<string, TranscriptNotice[]>();
  const push = (id: string, notice: TranscriptNotice | undefined) => {
    if (notice) notices.set(id, [...(notices.get(id) ?? []), notice]);
  };
  const byId = new Map(entries.map((e) => [e.id, e]));
  const ancestor = (entry: SessionEntry, match: (e: SessionEntry) => boolean) => {
    let current = entry.parentId ? byId.get(entry.parentId) : undefined;
    while (current && !match(current)) current = current.parentId ? byId.get(current.parentId) : undefined;
    return current;
  };
  // Cache warming shows only on the branch it was billed on.
  const onBranch = new Set<string>();
  for (let e = options.leafId ? byId.get(options.leafId) : undefined; e; e = e.parentId ? byId.get(e.parentId) : undefined) onBranch.add(e.id);
  const prices: CacheReadPrices = new Map();
  for (const entry of entries) {
    const message = assistantOf(entry);
    if (message) notePrice(prices, message);
  }
  let prev: PreviousRequest | undefined;
  const warmLines = new Map<string, Extract<TranscriptNotice, { kind: "cache_warm" }>>();
  for (const entry of entries) {
    const message = assistantOf(entry);
    if (message) {
      const miss = detectMiss(prev, message, prices);
      prev = asPrevious(message, prev?.reportedCache ?? false) ?? prev;
      if (message.stopReason === "aborted" || message.stopReason === "error") continue;
      if (miss) push(entry.id, cacheMissNotice(miss));
      const dropped = getDroppedReasoning(message);
      if (dropped) {
        const previous = ancestor(entry, (e) => Boolean(assistantOf(e)));
        push(entry.id, droppedNotice(dropped, previous?.type === "message" ? getDroppedReasoning(previous.message) : undefined));
      }
      continue;
    }
    prev = stepScan(prev, entry);
    if (entry.type === "usage" && entry.kind === "cache_warm" && isUsage(entry.usage) && (!options.leafId || onBranch.has(entry.id))) {
      const anchor = ancestor(entry, rendersStandalone);
      if (!anchor) continue;
      const cost = num(entry.usage.cost.total);
      const note = typeof entry.note === "string" && entry.note ? entry.note : undefined;
      // Back-to-back warms are one line with the cumulative cost, as pi's TUI draws them.
      const previous = entry.parentId ? warmLines.get(entry.parentId) : undefined;
      if (previous && previous.note === note && notices.get(anchor.id)?.at(-1) === previous) {
        previous.cost += cost;
        warmLines.set(entry.id, previous);
        continue;
      }
      const line = { kind: "cache_warm" as const, cost, ...(note ? { note } : {}) };
      warmLines.set(entry.id, line);
      push(anchor.id, line);
    } else if (entry.type === "compaction") push(entry.id, summaryNotice("compaction", entry.usage));
    else if (entry.type === "branch_summary" && entry.summary) push(entry.id, summaryNotice("branch_summary", entry.usage));
  }
  return notices;
}

export const shownNotices = (list: readonly TranscriptNotice[], settings: NoticeSettings): TranscriptNotice[] => list.filter((n) => settings[NOTICE_SETTING_OF_KIND[n.kind]]);

/** The notices `settings` shows, by entry id; undefined while all are off. */
export function sessionTranscriptNotices(entries: readonly SessionEntry[], settings: NoticeSettings, leafId?: string | null): Map<string, TranscriptNotice[]> | undefined {
  if (!Object.values(settings).some(Boolean)) return undefined;
  const shown = new Map<string, TranscriptNotice[]>();
  for (const [id, list] of collectTranscriptNotices(entries, { leafId })) {
    const visible = shownNotices(list, settings);
    if (visible.length > 0) shown.set(id, visible);
  }
  return shown;
}

/** `context` with each message carrying the notices of its entry. */
export function attachTranscriptNotices<T extends { messages: unknown[]; entryIds: string[] }>(context: T, notices: Map<string, TranscriptNotice[]> | undefined): T {
  if (!notices || notices.size === 0) return context;
  const messages = context.messages.map((message, i) => {
    const list = notices.get(context.entryIds[i] ?? "");
    return list ? withTranscriptNotices(message as object, list) : message;
  });
  return { ...context, messages };
}

/** The scan state of a running session, fed with its entries and then its events. */
export class NoticeTracker {
  private prev: PreviousRequest | undefined;
  private readonly prices: CacheReadPrices = new Map();
  private lastDropped: Dropped | undefined;

  constructor(entries: readonly SessionEntry[] = []) {
    for (const entry of entries) this.noteEntry(entry);
  }

  private noteEntry(entry: SessionEntry): void {
    const message = assistantOf(entry);
    if (!message) {
      this.prev = stepScan(this.prev, entry);
      return;
    }
    notePrice(this.prices, message);
    this.prev = asPrevious(message, this.prev?.reportedCache ?? false) ?? this.prev;
    this.lastDropped = getDroppedReasoning(message);
  }

  /**
   * An entry pi appended while the session runs (`entry_appended`): cache warming primes the scan, a compaction or
   * branch summary resets it. A message entry is left out: its `message_end` came first and moved the scan past it.
   */
  appended(entry: SessionEntry): void {
    if (entry.type !== "message") this.noteEntry(entry);
  }

  /** A compaction ended: the next prompt is new content. */
  compacted(): void {
    this.prev = undefined;
  }

  /** The notices of an assistant message as it ends, then the state moves past it. */
  assistantEnded(message: unknown): TranscriptNotice[] {
    const assistant = usageMessage(message);
    if (!assistant) return [];
    notePrice(this.prices, assistant);
    const notices: TranscriptNotice[] = [];
    const miss = detectMiss(this.prev, assistant, this.prices);
    this.prev = asPrevious(assistant, this.prev?.reportedCache ?? false) ?? this.prev;
    const dropped = getDroppedReasoning(assistant);
    const previousDropped = this.lastDropped;
    this.lastDropped = dropped;
    if (assistant.stopReason === "aborted" || assistant.stopReason === "error") return [];
    const missNotice = miss ? cacheMissNotice(miss) : undefined;
    if (missNotice) notices.push(missNotice);
    const drop = dropped ? droppedNotice(dropped, previousDropped) : undefined;
    if (drop) notices.push(drop);
    return notices;
  }
}
