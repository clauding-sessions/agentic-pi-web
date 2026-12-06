// The chat's window onto its history: only the last rows render at first, and reaching the top
// (the sentinel row) shows more, fetching the previous page from the server once all loaded rows
// show, while the scroll position stays where it was.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { AgentSessionController } from "@/hooks/useAgentSession";
import { captureScrollDistance, getNextVisibleCount, restoreScrollTop, VISIBLE_PAGE_SIZE } from "@/lib/transcript/chat-lazy-load";
import type { SessionInfo } from "@/lib/types";

interface Options {
  session: SessionInfo | null;
  sessionIdRef: RefObject<string | null>;
  messageCount: number;
  entryIds: readonly (string | undefined)[];
  historyCursor: string | null;
  hasEarlierMessages: boolean;
  activeLeafId: string | null;
  loadContext: AgentSessionController["loadContext"];
  scrollContainerRef: RefObject<HTMLDivElement | null>;
}

export function useHistoryWindow({ session, sessionIdRef, messageCount, entryIds, historyCursor, hasEarlierMessages, activeLeafId, loadContext, scrollContainerRef }: Options) {
  const [visibleCount, setVisibleCount] = useState(VISIBLE_PAGE_SIZE);
  // State, not a ref: the sentinel can appear with nothing else changing (a finished turn
  // regrouped into more rows), and must get an observer then.
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  const prevScrollDistanceRef = useRef<number | null>(null);
  const loadingOlderRef = useRef(false);
  /** The loaded history as last rendered, for work that outlives a render (restore, search). */
  const historyRef = useRef({ entryIds, historyCursor, hasEarlierMessages });
  historyRef.current = { entryIds, historyCursor, hasEarlierMessages };

  // The cursor of the older page asked for last, kept until the next cursor renders: the page
  // lands, and loadingOlderRef clears, a moment before that render, and an observer report in
  // between still holds this cursor.
  const requestedCursorRef = useRef<string | null>(null);
  const loadOlderPage = useCallback(async (sid: string, before: string, options?: { tail?: number; signal?: AbortSignal }) => {
    requestedCursorRef.current = before;
    const context = await loadContext(sid, activeLeafId, before, options);
    // Nothing landed, so the same page may be asked for again.
    if (!context && requestedCursorRef.current === before) requestedCursorRef.current = null;
    return context;
  }, [activeLeafId, loadContext]);
  useEffect(() => {
    // A reloaded history can come back to a cursor asked for before.
    if (historyCursor !== requestedCursorRef.current) requestedCursorRef.current = null;
  }, [historyCursor]);

  // The sentinel at the top of the list coming into view shows the next page.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!sentinel || !container) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        // Skip while a page is already loading.
        if (loadingOlderRef.current) return;
        if (!hasEarlierMessages) {
          // Everything is loaded, yet the sentinel shows: the messages render as more rows than
          // the window holds (an answer and its thinking are two), so widen the window. The
          // observer is renewed with it, in case the sentinel stays in view.
          prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
          setVisibleCount((current) => getNextVisibleCount(current));
          return;
        }
        // Fetch the previous page from the server and prepend it (loadContext handles prepend
        // and scroll anchoring).
        const oldestId = historyCursor;
        // Its page already landed; the next cursor has not rendered yet.
        if (!oldestId || oldestId === requestedCursorRef.current) return;
        const sid = session?.id ?? sessionIdRef.current;
        if (!sid) return;
        loadingOlderRef.current = true;
        prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
        void loadOlderPage(sid, oldestId).finally(() => {
          loadingOlderRef.current = false;
        });
      },
      { root: container, threshold: 0 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, visibleCount, historyCursor, hasEarlierMessages, session, loadOlderPage, sessionIdRef, scrollContainerRef]);

  // The window stays at least as large as what is loaded, so prepended (older) pages show
  // instead of being sliced off the top.
  useEffect(() => {
    setVisibleCount((current) => Math.max(current, messageCount));
  }, [messageCount]);

  // After the window grew at the top, the scroll position is put back so the view does not jump.
  useEffect(() => {
    if (prevScrollDistanceRef.current == null) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    container.scrollTop = restoreScrollTop(container.scrollHeight, prevScrollDistanceRef.current);
    prevScrollDistanceRef.current = null;
  }, [visibleCount, scrollContainerRef]);

  /** Shows at least `count` rows. */
  const showAtLeast = useCallback((count: number) => setVisibleCount((current) => Math.max(current, count)), []);

  return { visibleCount, setVisibleCount, showAtLeast, setSentinel, loadOlderPage, loadingOlderRef, prevScrollDistanceRef, historyRef };
}

export type HistoryWindow = ReturnType<typeof useHistoryWindow>;
