// What the page opens with: the URL's `?cwd=`, `?session=` and `?sidebar=`, else this tab's memory
// of its last session or composer, and whether that first session has been found yet.

import { useState } from "react";
import { getInitialNavigation, linkedSessionId, withTabOpen } from "@/lib/navigation/initial-navigation";
import { getTabOpen } from "@/lib/navigation/tab-session";

export function useInitialNavigation(searchParams: URLSearchParams) {
  const [initialNavigation] = useState(() => withTabOpen(getInitialNavigation(searchParams), getTabOpen()));
  const initialSessionId = initialNavigation.sessionId;
  // True once the initial session has been found in the list (or there is none).
  const [initialSessionRestored, setInitialSessionRestored] = useState<boolean>(() => !initialSessionId);

  return {
    initialNavigation,
    initialSessionId,
    initialLinkedSessionId: linkedSessionId(initialNavigation),
    initialSessionRestored,
    setInitialSessionRestored,
  };
}
