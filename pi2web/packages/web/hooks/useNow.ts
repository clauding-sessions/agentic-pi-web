// The current time (Date.now()), moving on every `intervalMs` while that is
// not null: relative times and countdowns re-render without anything else.
import { useEffect, useState } from "react";

export function useNow(intervalMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (intervalMs === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}
