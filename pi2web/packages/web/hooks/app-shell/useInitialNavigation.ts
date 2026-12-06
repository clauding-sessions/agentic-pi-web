// What the page opens with: the URL's `?cwd=`, `?session=` and `?sidebar=`, else this tab's memory
// of its last session or composer, and whether that first session has been found yet.

import { useLayoutEffect, useState } from "react";
import { getInitialNavigation, linkedSessionId, withTabOpen } from "@/lib/initial-navigation";
import { getTabOpen } from "@/lib/tab-session";

export function useInitialNavigation(searchParams: URLSearchParams) {
  const [initialNavigation, setInitialNavigation] = useState(() => getInitialNavigation(searchParams));
  const initialSessionId = initialNavigation.sessionId;
  // True once the initial ?session= URL param has been resolved (or confirmed absent)
  const [initialSessionRestored, setInitialSessionRestored] = useState<boolean>(() => !initialSessionId);
  // The tab's memory applies after the first render, before the first paint (withTabOpen).
  useLayoutEffect(() => {
    const next = withTabOpen(initialNavigation, getTabOpen());
    if (next === initialNavigation) return;
    setInitialNavigation(next);
    if (next.sessionId) setInitialSessionRestored(false);
  }, [initialNavigation]);

  return {
    initialNavigation,
    initialSessionId,
    initialLinkedSessionId: linkedSessionId(initialNavigation),
    initialSessionRestored,
    setInitialSessionRestored,
  };
}
