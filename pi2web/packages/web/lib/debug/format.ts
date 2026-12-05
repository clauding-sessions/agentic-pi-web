// The debug panel's words and numbers (components/DebugPanel.tsx): translation keys for codes chosen at run time
// (literal maps, so the translation tests find them), durations, countdowns, sizes and the server's clock.

import type {
  DebugEventStreamState,
  DebugSessionSummary,
  DebugStreamCloseReason,
  DebugTrackedEventSource,
  DebugTrackedEventSourceKind,
  DebugWrapperSnapshot,
} from "@/lib/debug-types";
import type { SubagentSessionStatus } from "@/lib/types";
import type { Translate } from "@/lib/i18n/types";
import type { DebugPollFailure } from "./poller";

export const DEBUG_STREAM_STATE_KEYS: Record<DebugEventStreamState, string> = {
  idle: "debug.stream.state.idle",
  connecting: "debug.stream.state.connecting",
  connected: "debug.stream.state.connected",
  retrying: "debug.stream.state.retrying",
};

export const DEBUG_STREAM_ERROR_KEYS: Record<"ready_timeout" | "startup_error" | "error" | "stale", string> = {
  ready_timeout: "debug.stream.error.readyTimeout",
  startup_error: "debug.stream.error.startup",
  error: "debug.stream.error.error",
  stale: "debug.stream.error.stale",
};

export const DEBUG_REATTACH_REASON_KEYS: Record<"visible" | "activity", string> = {
  visible: "debug.stream.reattach.visible",
  activity: "debug.stream.reattach.activity",
};

export const DEBUG_SOURCE_KIND_KEYS: Record<DebugTrackedEventSourceKind, string> = {
  agent: "debug.page.source.agent",
  "file-watch": "debug.page.source.fileWatch",
};

export const DEBUG_SOURCE_STATE_KEYS: Record<DebugTrackedEventSource["state"], string> = {
  connecting: "debug.page.source.connecting",
  open: "debug.page.source.open",
};

export const DEBUG_LEASE_OUTCOME_KEYS: Record<"reply" | "unanswered" | "error", string> = {
  reply: "debug.lease.outcome.reply",
  unanswered: "debug.lease.outcome.unanswered",
  error: "debug.lease.outcome.error",
};

export const DEBUG_SESSION_STATE_KEYS: Record<DebugSessionSummary["state"], string> = {
  alive: "debug.state.alive",
  closing: "debug.state.closing",
  none: "debug.state.none",
};

export const DEBUG_EXTENSIONS_KEYS: Record<DebugWrapperSnapshot["extensions"], string> = {
  binding: "debug.server.extensions.binding",
  bound: "debug.server.extensions.bound",
  failed: "debug.server.extensions.failed",
  none: "debug.server.extensions.none",
};

export const DEBUG_POLL_FAILURE_KEYS: Record<DebugPollFailure["kind"], string> = {
  timeout: "debug.poll.timeout",
  http: "debug.poll.http",
  network: "debug.poll.network",
  invalid: "debug.poll.invalid",
};

/** A subagent run's status: the agent switcher's words, and "unknown" for one the server could not read. */
export const DEBUG_RUN_STATUS_KEYS: Record<SubagentSessionStatus | "unknown", string> = {
  starting: "agentSwitcher.status.starting",
  queued: "agentSwitcher.status.queued",
  running: "agentSwitcher.status.running",
  completed: "agentSwitcher.status.completed",
  failed: "agentSwitcher.status.failed",
  aborted: "agentSwitcher.status.aborted",
  interrupted: "agentSwitcher.status.interrupted",
  unknown: "debug.unknown",
};

export const DEBUG_CLOSE_REASON_KEYS: Record<DebugStreamCloseReason, string> = {
  released: "debug.stream.close.released",
  grace_end: "debug.stream.close.graceEnd",
  send_failed: "debug.stream.close.sendFailed",
  set_tools: "debug.stream.close.setTools",
  rebuilt: "debug.stream.close.rebuilt",
  deselected: "debug.stream.close.deselected",
  stuck: "debug.stream.close.stuck",
  replaced: "debug.stream.close.replaced",
};

/**
 * A code the panel shows (a server's string, a close reason): its word from one of the maps above,
 * else the code as it came, so a value newer than the map still reads as itself.
 */
export function translateDebugCode(code: string, keys: Readonly<Record<string, string>>, t: Translate): string {
  return Object.prototype.hasOwnProperty.call(keys, code) ? t(keys[code]) : code;
}

const SECOND = 1000;

const MINUTE = 60 * SECOND;

const HOUR = 60 * MINUTE;

const DAY = 24 * HOUR;

export function clampMs(ms: number): number {
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** A duration in the panel: "350 ms", "42s", "8m 05s", "2h 03m", "3d 4h". */
export function formatDebugDuration(ms: number, t: Translate): string {
  const value = clampMs(ms);
  if (value < SECOND) return t("debug.duration.ms", { count: Math.floor(value) });
  if (value < MINUTE) return t("debug.duration.seconds", { count: Math.floor(value / SECOND) });
  if (value < HOUR) {
    return t("debug.duration.minutesSeconds", { minutes: Math.floor(value / MINUTE), seconds: pad2(Math.floor((value % MINUTE) / SECOND)) });
  }
  if (value < DAY) {
    return t("debug.duration.hoursMinutes", { hours: Math.floor(value / HOUR), minutes: pad2(Math.floor((value % HOUR) / MINUTE)) });
  }
  return t("debug.duration.daysHours", { days: Math.floor(value / DAY), hours: Math.floor((value % DAY) / HOUR) });
}

/** A duration in a session row: one unit, "42s", "8m", "2h", "3d". */
export function formatShortDebugDuration(ms: number, t: Translate): string {
  const value = clampMs(ms);
  if (value < MINUTE) return t("debug.duration.seconds", { count: Math.floor(value / SECOND) });
  if (value < HOUR) return t("debug.duration.minutes", { count: Math.floor(value / MINUTE) });
  if (value < DAY) return t("debug.duration.hours", { count: Math.floor(value / HOUR) });
  return t("debug.duration.days", { count: Math.floor(value / DAY) });
}

export function formatAgo(ms: number, t: Translate): string {
  return t("debug.time.ago", { time: formatDebugDuration(ms, t) });
}

/**
 * The page table's stream and lease times: whole seconds, never ms, which flickered by each second.
 * An age rounds down ("0s" just after a byte), a countdown up ("in 1s" until it is due).
 */
export function formatDebugSeconds(ms: number, t: Translate, round: "floor" | "ceil" = "floor"): string {
  const seconds = Math[round](clampMs(ms) / SECOND);
  return seconds < 60 ? t("debug.duration.seconds", { count: seconds }) : formatDebugDuration(seconds * SECOND, t);
}

/** formatCountdown() in whole seconds. */
export function formatSecondsCountdown(ms: number, t: Translate): string {
  return ms > 0 ? t("debug.time.in", { time: formatDebugSeconds(ms, t, "ceil") }) : t("debug.time.due");
}

/** "in 8m 05s", or "due" once the time has come (the next answer says what happened). */
export function formatCountdown(ms: number, t: Translate): string {
  return ms > 0 ? t("debug.time.in", { time: formatDebugDuration(ms, t) }) : t("debug.time.due");
}

export function formatBytes(bytes: number): string {
  const value = clampMs(bytes);
  if (value < 1024) return `${Math.floor(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function shortDebugId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/**
 * Server times read on the server's clock: the answer's own `now` plus the time the browser
 * counted since it arrived. The browser's clock is never compared with a server time.
 */
export interface DebugServerClock {
  /** Milliseconds until a server time (negative once past). */
  remaining(at: number): number;
  /** Milliseconds since a server time. */
  age(at: number): number;
}

export function debugServerClock(serverNow: number, receivedAt: number, localNow: number): DebugServerClock {
  // The browser's clock can step back: the reply never gets younger than it arrived.
  const since = Math.max(0, localNow - receivedAt);
  return {
    remaining: (at) => at - serverNow - since,
    age: (at) => serverNow - at + since,
  };
}

/** The lease's next renewal: a whole number of intervals after the renewal timer started. */
export function nextLeaseRenewalAt(renewStartedAt: number | null, intervalMs: number, now: number): number | null {
  if (renewStartedAt === null || !(intervalMs > 0)) return null;
  const elapsed = Math.max(0, now - renewStartedAt);
  return renewStartedAt + (Math.floor(elapsed / intervalMs) + 1) * intervalMs;
}
