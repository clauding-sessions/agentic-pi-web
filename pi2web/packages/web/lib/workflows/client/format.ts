// [agentic-fork] Small display helpers of the workflow area.

import type { ExecutionStatus } from "../types";

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "–";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes} min ${seconds} s`;
}

export function formatCost(usd: number | undefined): string {
  if (!usd) return "$0";
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

export function formatTime(iso: string | undefined, locale: string): string {
  if (!iso) return "–";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "–";
  return date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "medium" });
}

export const STATUS_ICON: Record<ExecutionStatus, string> = {
  new: "executions",
  running: "spinner",
  waiting: "executions",
  success: "check",
  error: "alert",
  canceled: "stop",
  crashed: "alert",
};

/** "1 item" / "N items" in the current language. */
export function itemsLabel(t: (key: string, params?: Record<string, string | number>) => string, count: number): string {
  return count === 1 ? t("workflows.data.item") : t("workflows.data.items", { count });
}

/** A step's execution time, short: "850 ms", "1.2 s". */
export function formatMs(ms: number | undefined): string {
  if (ms === undefined) return "";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}
