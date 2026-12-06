// How the debug panel shows what it read: tones and labels, scales, this page's connection pool and the
// sparkline of poll samples.

import type {
  DebugEventConnectionSnapshot,
  DebugMcpServer,
  DebugRunningPoll,
  DebugTrackedEventSource,
  DebugTrackedEventSourceKind,
} from "@/lib/debug/debug-types";
import { projectNameOf } from "@/lib/session-tree/families";
import type { Translate } from "@/lib/i18n/types";
import {
  clampMs,
  DEBUG_SOURCE_KIND_KEYS,
  DEBUG_SOURCE_STATE_KEYS,
  type DebugServerClock,
  formatAgo,
  shortDebugId,
} from "./format";
import { DEBUG_POLL_MS, DEBUG_POLL_TIMEOUT_MS, type DebugServerReading } from "./poller";

/** How a mark is drawn: the theme's text, dim and accent colors, or the panel's three state colors. */
export type DebugTone = "ok" | "accent" | "muted" | "dim" | "warning" | "error";

/** A session's name for the panel, from the session list; null when the list does not have it. */
export type DebugTitleOf = (sessionId: string) => string | null;

/** The panel's parts of one line, the empty ones left out. */
export const joinParts = (parts: readonly (string | null | false | undefined)[]) => parts.filter(Boolean).join(" · ");

/** A stream's tone by the page holding it: this page accent, another page muted, none dim. */
export function debugHolderTone(holder: string | null, myHolder: string | null): DebugTone {
  if (holder === null) return "dim";
  return holder === myHolder ? "accent" : "muted";
}

/** "this page 3fa2c1d9", "other page 9e8d7c6b", or "no page id" for a stream opened without one. */
export function debugHolderLabel(holder: string | null, myHolder: string | null, t: Translate): string {
  if (holder === null) return t("debug.holder.none");
  return `${t(holder === myHolder ? "debug.holder.thisPage" : "debug.holder.otherPage")} ${shortDebugId(holder)}`;
}

/** This page's entries first, the rest in the order given. */
export function thisPageFirst<T extends { holder: string | null }>(items: readonly T[], myHolder: string | null): T[] {
  const mine = items.filter((item) => item.holder !== null && item.holder === myHolder);
  return [...mine, ...items.filter((item) => !mine.includes(item))];
}

/** "SSE: 2 (this page 1, other page 1)": a badge run's name, counting this page's apart. */
export function holderGroupLabel(name: string, holders: readonly (string | null)[], myHolder: string | null, t: Translate): string {
  const mine = holders.filter((holder) => holder !== null && holder === myHolder).length;
  return `${name}: ${holders.length} (${t("debug.holder.thisPage")} ${mine}, ${t("debug.holder.otherPage")} ${holders.length - mine})`;
}

/** What a session's status slot shows: awaiting input wins over running, as in the sidebar. */
export type DebugStatusState = "running" | "awaiting" | "alive" | "closing" | "none" | "starting";

export const DEBUG_STATUS_KEYS: Record<DebugStatusState, string> = {
  running: "debug.overlay.running",
  awaiting: "debug.overlay.awaiting",
  alive: "debug.state.alive",
  closing: "debug.state.closing",
  none: "debug.state.none",
  starting: "debug.server.starting",
};

export function debugStatusState(session: { awaitingInput: boolean; running: boolean; state: "alive" | "closing" | "none" }): DebugStatusState {
  if (session.awaitingInput) return "awaiting";
  if (session.running) return "running";
  return session.state;
}

/** A page source's name: a chat stream's session title (else its short id), a watched file's folder name. */
export function sourceDisplayLabel(source: { kind: DebugTrackedEventSourceKind; label: string | null }, titleOf?: DebugTitleOf): string {
  if (source.label === null) return "—";
  if (source.kind === "agent") return titleOf?.(source.label) ?? shortDebugId(source.label);
  return projectNameOf(source.label);
}

/** A value's share of the scale it is drawn against, 0..1; null when there is no scale. */
export function barFraction(value: number, scale: number): number | null {
  if (!(scale > 0)) return null;
  const fraction = value / scale;
  if (!Number.isFinite(fraction)) return 0;
  return Math.min(1, Math.max(0, fraction));
}

/** The time since the chat's stream last sent anything, while its watchdog judges it; else null. */
export function streamFreshness(connection: DebugEventConnectionSnapshot | null, now: number): { ageMs: number; staleAfterMs: number } | null {
  if (!connection || connection.state !== "connected" || !connection.watchdogArmed) return null;
  const staleAfterMs = connection.staleAfterMs;
  if (staleAfterMs === null || !(staleAfterMs > 0) || connection.lastSeenAt === null) return null;
  return { ageMs: Math.max(0, now - connection.lastSeenAt), staleAfterMs };
}

/** Silence on the chat's stream: amber from half the watchdog's limit, red once it is reached. */
export function freshnessTone(ageMs: number, staleAfterMs: number): "dim" | "warning" | "error" {
  if (!(staleAfterMs > 0)) return "dim";
  if (ageMs >= staleAfterMs) return "error";
  return ageMs >= staleAfterMs / 2 ? "warning" : "dim";
}

/** An MCP server's dot: filled for a settled state, a ring while it connects or after it was let go. */
export function mcpServerTone(server: DebugMcpServer): { tone: DebugTone; filled: boolean } {
  if (server.hasError || server.state === "failed" || server.state === "conflict") return { tone: "error", filled: true };
  if (server.released) return { tone: "dim", filled: false };
  if (server.state === "connected") return { tone: "ok", filled: true };
  if (server.state === "connecting") return { tone: "warning", filled: false };
  if (server.state === "needs-auth" || server.state === "not-trusted" || server.state === "disconnected") return { tone: "warning", filled: true };
  return { tone: "muted", filled: false };
}

/** HTTP/1.1's connections per origin, for all of a browser's tabs (#1283). */
export const HTTP1_CONNECTIONS = 6;

/** One of this page's sources as the meter draws it. */
export interface DebugPoolSlot {
  id: number;
  kind: DebugTrackedEventSourceKind;
  label: string | null;
  /** The chat's own stream (an agent source for the session the chat works on). */
  chat: boolean;
  connecting: boolean;
  opens: number;
  errors: number;
  createdAt: number;
}

export interface DebugPool {
  protocol: string | null;
  /** Six slots on HTTP/1.1; no slots (null) on h2/h3 or an unknown protocol. */
  cap: typeof HTTP1_CONNECTIONS | null;
  /** The sources drawn, oldest first: at most the cap. */
  slots: DebugPoolSlot[];
  /** Every source this page holds. */
  mine: number;
  /** Sources past the cap. */
  overflow: number;
  /** Every source this page holds, by kind: the meter's name says what its slots count. */
  kinds: Record<DebugTrackedEventSourceKind, number>;
  /** The count's tone: amber at five of six open, red at six or more (a source still connecting holds none). */
  tone: "dim" | "warning" | "error";
}

/** This page's sources against HTTP/1.1's six connections; other pages' streams are never counted here. */
export function poolSlots(sources: readonly DebugTrackedEventSource[], protocol: string | null, chatSessionId: string | null): DebugPool {
  const ordered = [...sources].sort((a, b) => a.createdAt - b.createdAt);
  const all = ordered.map((source): DebugPoolSlot => ({
    id: source.id,
    kind: source.kind,
    label: source.label,
    chat: source.kind === "agent" && chatSessionId !== null && source.label === chatSessionId,
    connecting: source.state === "connecting",
    opens: source.opens,
    errors: source.errors,
    createdAt: source.createdAt,
  }));
  const cap = protocol === "http/1.1" ? HTTP1_CONNECTIONS : null;
  const mine = all.length;
  // Between an EventSource's retries nothing is connected: only open sources take a connection.
  const held = all.filter((slot) => !slot.connecting).length;
  // All of them, those past the cap too.
  const kinds: Record<DebugTrackedEventSourceKind, number> = { agent: 0, "file-watch": 0 };
  for (const slot of all) kinds[slot.kind] = (kinds[slot.kind] ?? 0) + 1;
  return {
    protocol,
    cap,
    slots: cap === null ? all : all.slice(0, cap),
    mine,
    overflow: cap === null ? 0 : Math.max(0, mine - cap),
    kinds,
    tone: cap === null ? "dim" : held >= cap ? "error" : held >= cap - 1 ? "warning" : "dim",
  };
}

/** "Agent 1", "File watch 2": the kinds this page holds, for the meter's name. */
export function debugPoolKindCounts(pool: DebugPool, t: Translate): string[] {
  return (Object.keys(DEBUG_SOURCE_KIND_KEYS) as DebugTrackedEventSourceKind[])
    .filter((kind) => pool.kinds[kind] > 0)
    .map((kind) => `${t(DEBUG_SOURCE_KIND_KEYS[kind])} ${pool.kinds[kind]}`);
}

/** "File watch · app.tsx · open · opened 1× · 0 errors · 4m 12s ago". */
export function debugSlotTitle(slot: DebugPoolSlot, now: number, t: Translate, titleOf?: DebugTitleOf): string {
  return joinParts([
    t(DEBUG_SOURCE_KIND_KEYS[slot.kind]),
    sourceDisplayLabel(slot, titleOf),
    t(DEBUG_SOURCE_STATE_KEYS[slot.connecting ? "connecting" : "open"]),
    t("debug.page.sourceCounts", { opens: slot.opens, errors: slot.errors }),
    formatAgo(now - slot.createdAt, t),
  ]);
}

/** This page's agent streams for a session: the share of the server's count that is ours. */
export function pageAgentStreamCount(sources: readonly DebugTrackedEventSource[], sessionId: string): number {
  return sources.filter((source) => source.kind === "agent" && source.label === sessionId).length;
}

/** Round trips kept per sparkline. */
export const DEBUG_SAMPLE_COUNT = 30;

export interface DebugSample {
  ms: number;
  tone: "dim" | "warning" | "error";
  /** No answer: drawn at full height. */
  failed: boolean;
}

export interface DebugSamples {
  poll: DebugSample[];
  running: DebugSample[];
}

export const EMPTY_DEBUG_SAMPLES: DebugSamples = { poll: [], running: [] };

function answeredSample(ms: number): DebugSample {
  const value = clampMs(ms);
  return { ms: value, tone: value >= DEBUG_POLL_MS ? "warning" : "dim", failed: false };
}

/** The panel's own poll: its round trip, or a failure (a timeout amber, anything else red). */
export function debugPollSample(reading: DebugServerReading): DebugSample | null {
  if (reading.failure) {
    const timeout = reading.failure.kind === "timeout";
    return { ms: timeout ? DEBUG_POLL_TIMEOUT_MS : 0, tone: timeout ? "warning" : "error", failed: true };
  }
  return reading.roundTripMs === null ? null : answeredSample(reading.roundTripMs);
}

/** The sidebar's running poll; an aborted one (the page hid, a newer poll replaced it) is no sample. */
export function runningPollSample(last: DebugRunningPoll["last"]): DebugSample | null {
  if (!last || last.outcome === "aborted") return null;
  if (last.outcome === "error") return { ms: clampMs(last.durationMs), tone: "error", failed: true };
  return answeredSample(last.durationMs);
}

export function pushDebugSample(list: readonly DebugSample[], sample: DebugSample, max = DEBUG_SAMPLE_COUNT): DebugSample[] {
  const next = [...list, sample];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** A bar's height, 0..1: the poll's 5 s timeout is full height, on a square-root scale (20 ms a stub, 2 s most of it). */
export function sparkHeight(ms: number): number {
  return Math.min(1, Math.max(0.08, Math.sqrt(clampMs(ms) / DEBUG_POLL_TIMEOUT_MS)));
}

/** Answered samples only: how many, their median and their longest. */
export function sparkStats(samples: readonly DebugSample[]): { count: number; median: number; max: number } {
  const answered = samples.filter((sample) => !sample.failed).map((sample) => sample.ms).sort((a, b) => a - b);
  if (answered.length === 0) return { count: 0, median: 0, max: 0 };
  const middle = Math.floor(answered.length / 2);
  const median = answered.length % 2 === 1 ? answered[middle] : (answered[middle - 1] + answered[middle]) / 2;
  return { count: answered.length, median, max: answered[answered.length - 1] };
}

/** What every part of the view reads. */
export interface DebugViewContext {
  t: Translate;
  /** The browser's clock when the page was read: the page's own times count from it. */
  now: number;
  /** Server times, on the server's clock; null before an answer. */
  clock: DebugServerClock | null;
  /** This page's id: its streams are the filled ones. */
  myHolder: string | null;
  titleOf: DebugTitleOf;
}
