// Reopens a viewer's file watch when the browser gave up on it or it went quiet.

import { useCallback, useRef, useState } from "react";
import { FILE_WATCH_HEARTBEAT_MS } from "@/lib/files/file-version";

/**
 * Keeps a viewer's file watch alive. The browser never retries an EventSource
 * whose reconnect got an HTTP error (a proxy's 502 while pi-web restarts), and a
 * half-open connection (sleep, a dropped NAT entry) goes quiet without one.
 * Either way the viewer opens a new watch; its `connected` reads the file again
 * if it changed meanwhile.
 */
export function useWatchRecovery(): [number, (es: EventSource) => () => void] {
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  const supervise = useCallback((es: EventSource) => {
    let stale: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const reopen = () => {
      clearTimeout(stale);
      es.close();
      retry ??= setTimeout(() => setAttempt((n) => n + 1), Math.min(1000 * 2 ** failures.current++, FILE_WATCH_HEARTBEAT_MS));
    };
    const alive = () => {
      clearTimeout(stale);
      stale = setTimeout(reopen, FILE_WATCH_HEARTBEAT_MS * 2.5);
    };
    es.addEventListener("connected", () => { failures.current = 0; });
    for (const name of ["connected", "change", "ping"]) es.addEventListener(name, alive);
    es.addEventListener("error", () => { if (es.readyState === EventSource.CLOSED) reopen(); });
    alive();
    return () => { clearTimeout(stale); clearTimeout(retry); };
  }, []);
  return [attempt, supervise];
}
