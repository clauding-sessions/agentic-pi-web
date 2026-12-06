// The chat's scroll position across visits: leaving a session saves the row at the top of the view
// (or "at the bottom"), and coming back scrolls to that row again, loading older pages until it
// is there. A search hit to open replaces the saved position.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { AgentSessionController } from "@/hooks/useAgentSession";
import { isScrollAtTail, VISIBLE_PAGE_SIZE } from "@/lib/transcript/chat-lazy-load";
import { findChatScrollAnchor, type ChatScrollPosition } from "@/lib/transcript/chat-scroll-position";
import type { HistoryWindow } from "./useHistoryWindow";

type SavedPosition = Extract<ChatScrollPosition, { atBottom: false }>;

/** The position still to restore: before the session loads, so its first scroll can wait for it. */
export function usePendingScrollRestore(searchTarget: unknown, initialScrollPosition: ChatScrollPosition | null | undefined) {
  const [pending, setPending] = useState<SavedPosition | null>(() => {
    const position = searchTarget ? null : initialScrollPosition ?? null;
    return position && !position.atBottom ? position : null;
  });
  // The saved row is among the loaded ones; it may still have to render.
  const [anchorReady, setAnchorReady] = useState(false);
  return { pending, setPending, anchorReady, setAnchorReady };
}

export type PendingScrollRestore = ReturnType<typeof usePendingScrollRestore>;

interface Options {
  sessionId: string | undefined;
  loading: boolean;
  searchTarget: unknown;
  onScrollPositionChange?: (sessionId: string, position: ChatScrollPosition) => void;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  /** The transcript's rows, each a direct child with its entry id. */
  rowsRef: RefObject<HTMLElement | null>;
  history: HistoryWindow;
  activeLeafId: string | null;
  entryIds: readonly (string | undefined)[];
  scrollToBottom: AgentSessionController["scrollToBottom"];
  scrollToMessage: AgentSessionController["scrollToMessage"];
}

export function useChatScrollRestore(restore: PendingScrollRestore, { sessionId, loading, searchTarget, onScrollPositionChange, scrollContainerRef, rowsRef, history, activeLeafId, entryIds, scrollToBottom, scrollToMessage }: Options) {
  const { pending, setPending, anchorReady, setAnchorReady } = restore;
  const { historyRef, loadingOlderRef, loadOlderPage, setVisibleCount, visibleCount } = history;
  const startedRef = useRef(false);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  // Leaving the session (or its leaf) saves where the view is.
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const rows = rowsRef.current;
    if (!sessionId || !onScrollPositionChange || !container || !rows) return;
    // The cursor of the oldest page loaded when the view is left, not when it was entered.
    const loadedCursor = () => historyRef.current.historyCursor;
    return () => {
      if (pendingRef.current) return;
      if (isScrollAtTail(container.scrollTop, container.clientHeight, container.scrollHeight)) {
        onScrollPositionChange(sessionId, { atBottom: true });
        return;
      }
      const viewportTop = container.getBoundingClientRect().top;
      const candidates = Array.from(rows.children).flatMap((element) => {
        if (!(element instanceof HTMLElement) || !element.dataset.entryId) return [];
        const rect = element.getBoundingClientRect();
        return [{ entryId: element.dataset.entryId, top: rect.top, bottom: rect.bottom }];
      });
      const anchor = findChatScrollAnchor(candidates, viewportTop);
      if (!anchor) return;
      onScrollPositionChange(sessionId, { atBottom: false, ...anchor, oldestEntryId: loadedCursor() });
    };
  }, [loading, onScrollPositionChange, scrollContainerRef, rowsRef, sessionId, historyRef]);

  useEffect(() => {
    if (searchTarget) setPending(null);
  }, [searchTarget, setPending]);

  // Loads older pages until the saved row is among them; without it, the view goes to the bottom.
  useEffect(() => {
    const position = pending;
    if (!position || !sessionId || loading || searchTarget || startedRef.current) return;
    startedRef.current = true;
    const controller = new AbortController();

    const locate = async () => {
      const initialHistory = historyRef.current;
      if (initialHistory.entryIds.includes(position.anchorEntryId)) {
        setVisibleCount((current) => Math.max(current, initialHistory.entryIds.length * 2));
        setAnchorReady(true);
        return;
      }

      loadingOlderRef.current = true;
      let before = initialHistory.historyCursor;
      let hasMore = initialHistory.hasEarlierMessages;
      try {
        while (hasMore && before && !controller.signal.aborted) {
          const context = await loadOlderPage(sessionId, before, { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (!context) {
            scrollToBottom("instant");
            setPending(null);
            return;
          }
          setVisibleCount((current) => current + Math.max(VISIBLE_PAGE_SIZE, context.messages.length * 2));
          if (context.entryIds.includes(position.anchorEntryId)) {
            setAnchorReady(true);
            return;
          }
          if (context.oldestEntryId === position.oldestEntryId) break;
          before = context.oldestEntryId;
          hasMore = context.hasMore;
        }
        if (!controller.signal.aborted) {
          scrollToBottom("instant");
          setPending(null);
        }
      } finally {
        loadingOlderRef.current = false;
      }
    };

    void locate();
    return () => {
      controller.abort();
      // A branch change cancels restoration and must reveal the new context.
      setPending(null);
    };
  }, [activeLeafId, loadOlderPage, loading, pending, scrollToBottom, searchTarget, sessionId, historyRef, loadingOlderRef, setVisibleCount, setPending, setAnchorReady]);

  // Once the saved row renders, the view scrolls to it.
  useLayoutEffect(() => {
    const position = pending;
    const rows = rowsRef.current;
    if (!position || !rows || searchTarget) return;
    const element = Array.from(rows.children).find((candidate) => (
      candidate instanceof HTMLElement && candidate.dataset.entryId === position.anchorEntryId
    ));
    if (element instanceof HTMLElement) {
      scrollToMessage(element, position.anchorOffset);
      setPending(null);
      return;
    }
    if (anchorReady) {
      scrollToBottom("instant");
      setPending(null);
    }
  }, [entryIds, pending, anchorReady, scrollToBottom, scrollToMessage, searchTarget, visibleCount, rowsRef, setPending]);
}
