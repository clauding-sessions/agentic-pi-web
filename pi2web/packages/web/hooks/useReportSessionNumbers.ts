// The chat hands its session's numbers (stats, context use) up to the page's top bar, only when one
// of them changed, and null when it goes.
import { useEffect, useRef } from "react";
import { contextUsageKey, sessionStatsKey, type ContextUsageView } from "@/lib/agent-session/chat-session-view";
import type { SessionStatsInfo } from "@/lib/pi-types";

function useReport<T>(value: T | null, key: string | null, report: ((value: T | null) => void) | undefined) {
  const valueRef = useRef(value);
  valueRef.current = value;
  useEffect(() => {
    report?.(valueRef.current);
  }, [key, report]);
  useEffect(() => () => { report?.(null); }, [report]);
}

export function useReportSessionNumbers(
  stats: SessionStatsInfo | null,
  contextUsage: ContextUsageView | null,
  onSessionStatsChange?: (stats: SessionStatsInfo | null) => void,
  onContextUsageChange?: (usage: ContextUsageView | null) => void,
) {
  useReport(stats, sessionStatsKey(stats), onSessionStatsChange);
  useReport(contextUsage, contextUsageKey(contextUsage), onContextUsageChange);
}
